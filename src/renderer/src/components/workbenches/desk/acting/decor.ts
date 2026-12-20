import * as T from 'three';
import type { Stage3DScene, Vec3 } from '@shared/staging';
import type { DeskWorld } from '../scene';
import { box, canvasMap, mesh, surface } from './props';

function oak() {
  const map = canvasMap(1024, 1024, (c) => {
    let seed = 5141;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    c.fillStyle = '#caa176';
    c.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 7200; i++) {
      const x = rand() * 1030 - 3,
        y = rand() * 1260 - 270;
      c.lineWidth = 0.2 + rand() * 1.2;
      c.strokeStyle = rand() > 0.46 ? 'rgba(118,68,43,.092)' : 'rgba(248,226,186,.115)';
      c.beginPath();
      c.moveTo(x, y);
      const dy = rand() * 330;
      c.bezierCurveTo(
        x + rand() * 2,
        y + dy * 0.21,
        x - rand() * 4,
        y + dy * 0.58,
        x + Math.sin(3 * x),
        y + dy,
      );
      c.stroke();
    }
    for (let i = 1; i < 5; i++) {
      c.fillStyle = 'rgba(71,35,15,.19)';
      c.fillRect(205 * i, 0, 0.7, 1024);
    }
  });
  return new T.MeshStandardMaterial({ map, roughness: 0.61 });
}
function officeGlass() {
  const map = canvasMap(1536, 1152, (c) => {
    const soft = c.createLinearGradient(0, 0, 375, 1152);
    soft.addColorStop(0, '#e0eeeb');
    soft.addColorStop(0.7, '#acc5ca');
    soft.addColorStop(1, '#658995');
    c.fillStyle = soft;
    c.fillRect(0, 0, 1536, 1152);
    c.filter = 'blur(12px)';
    for (let i = 0; i < 12; i++) {
      const x = i * 138,
        top = 175 + Math.sin(i * 9) * 238;
      c.fillStyle = i % 2 ? '#96b5bc' : '#bacdd1';
      c.fillRect(x, top, 137, 1152);
      for (let j = 0; j < 8; j++) {
        c.fillStyle = (i + j) % 3 ? '#c6dadd' : '#e7e8cb';
        c.fillRect(x + 9, top + 107 * j, 119, 35);
      }
    }
    c.fillStyle = '#68818b';
    c.fillRect(125, 620, 294, 545);
    c.fillRect(1020, 713, 554, 430);
    c.fillStyle = '#abb7af';
    c.fillRect(581, 610, 192, 481);
    c.filter = 'none';
    c.fillStyle = 'rgba(210,232,228,.46)';
    c.fillRect(0, 540, 1536, 248);
    for (let y = 540; y <= 790; y += 11) c.fillRect(0, y, 1536, 1);
    c.fillStyle = 'rgba(238,252,250,.5)';
    c.fillRect(0, 515, 1536, 5);
    c.fillRect(0, 806, 1536, 5);
    for (let i = 0; i < 14; i++) {
      c.fillStyle = 'rgba(245,255,250,.11)';
      c.beginPath();
      const x = i * 268 - 1410;
      c.moveTo(x, 0);
      c.lineTo(x + 130, 0);
      c.lineTo(x + 1190, 1152);
      c.lineTo(x + 1060, 1152);
      c.fill();
    }
  });
  return new T.MeshStandardMaterial({ map, roughness: 0.54, emissiveMap: map, emissive: '#434745' });
}
function plant(root: T.Group) {
  const pot = surface('#ded8c7');
  mesh(root, new T.CylinderGeometry(0.17, 0.135, 0.46, 32), pot, [0, 0.235, 0]);
  mesh(root, new T.CylinderGeometry(0.145, 0.14, 0.02, 28), surface('#705b49'), [0, 0.47, 0]);
  for (let i = 0; i < 19; i++) {
    const a = i * 2.4;
    const d = 0.32 + 0.11 * Math.cos(i * 2.2);
    const end = new T.Vector3(Math.sin(a) * d, 0.86 + Math.sin(i * 0.9) * 0.22 + 0.018 * i, Math.cos(a) * d);
    const dir = end.clone().sub(new T.Vector3(0, 0.46, 0)),
      l = dir.length();
    const stem = mesh(root, new T.CylinderGeometry(0.003, 0.007, l, 7), surface('#2c5841'), [0, 0.46, 0]);
    stem.position.addScaledVector(dir, 0.5);
    stem.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize());
    const leaf = mesh(
      root,
      new T.SphereGeometry(1, 12, 10).scale(0.087, 0.223, 0.025),
      surface(['#315d4d', '#47755d', '#466659'][i % 3]),
      end.toArray(),
    );
    leaf.rotation.set(0.72 + Math.sin(i) * 0.39, a, 0.18, 'YXZ');
  }
}
// Widen shadow coverage at the actor scale and add a material pass to the
// modular meeting-room kit only. Bespoke environments retain their own meshes.
export function dressRoom(world: DeskWorld, s: Stage3DScene, props: T.Group) {
  if(s.space)return;
  const lookup = (id: string) => s.actors.find((a) => a.id === id && !a.hidden && !a.shape);
  for (const o of world.scene.children.flatMap((c) => c.children)) {
    if (o instanceof T.DirectionalLight && o.castShadow) {
      o.shadow.mapSize.set(2048, 2048);
      o.shadow.radius = 3;
      o.shadow.normalBias = 0.002;
      o.shadow.bias = -0.00008;
      Object.assign(o.shadow.camera, { left: -2.5, right: 2.5, top: 2.5, bottom: -2.5 });
      o.shadow.camera.updateProjectionMatrix();
    }
  }
  if (!lookup('glass') || !lookup('frame-0.2')) return;
  const hide = (id: string) => {
    const p = world.pieces.get(id);
    if (p) p.root.visible = false;
  };
  const piece = (id: string) => {
    const a = lookup(id);
    if (!a) return;
    hide(a.id);
    const g = new T.Group();
    g.position.set(...a.pos);
    g.rotation.set(...a.rot);
    props.add(g);
    const center: Vec3 = [0, a.scale[1] * 0.5, 0];
    return { g, a, center };
  };
  const desk = piece('desk');
  if (desk) {
    box(desk.g, desk.a.scale, desk.center, oak(), 0.019);
    box(desk.g, [desk.a.scale[0] - 0.024, 0.015, desk.a.scale[2] - 0.023], [0, -0.004, 0], '#6d4730', 0.007);
  }
  for (const a of s.actors) {
    if (a.id.startsWith('seat-') || a.id.startsWith('back-')) {
      const p = piece(a.id);
      if (!p) continue;
      const back = a.id.startsWith('back-');
      box(p.g, a.scale, p.center, '#2b4350', 0.04);
      if (back)
        box(
          p.g,
          [0.039, a.scale[1] * 0.72, a.scale[2] * 0.93],
          [-Math.sign(a.pos[0]) * 0.037, 0.34, 0],
          '#3e5661',
          0.018,
        );
    }
    if (a.id.startsWith('post-')) {
      const p = piece(a.id);
      if (!p) continue;
      const m = surface('#51636b', 0.51);
      mesh(p.g, new T.CylinderGeometry(0.045, 0.038, 0.411, 24), m, [0, 0.22, 0]);
      mesh(p.g, new T.CylinderGeometry(0.205, 0.229, 0.033, 32), m, [0, 0.02, 0]);
    }
  }
  const glass = piece('glass')!;
  box(glass.g, glass.a.scale, glass.center, officeGlass());
  const door = piece('door');
  if (door) {
    box(door.g, door.a.scale, door.center, officeGlass());
    for (const side of [-1, 1])
      box(door.g, [0.023, door.a.scale[1], 0.024], [side * 0.46, door.center[1], 0.024], '#3f535e');
    box(door.g, [0.92, 0.021, 0.02], [0, door.a.scale[1], 0.024], '#3f535e');
  }
  const pot = piece('pot');
  if (pot && lookup('plant')) {
    hide('plant');
    plant(pot.g);
  }
  for (const v of world.scene.children.flatMap((c) => c.children)) {
    if (v instanceof T.DirectionalLight) {
      if (v.castShadow) {
        v.position.set(-2.7, 5.7, 3.2);
        v.intensity = 2.38;
        v.color.set('#fff1d9');
      } else v.intensity *= 0.67;
    }
  }
}

import * as T from 'three';
import type { CameraPreset } from '@shared/staging';
import { ratio } from '@shared/stage-tools';

export function seatMarker(color: string) {
  const base = new T.Group(),
    mat = new T.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.76,
      side: T.DoubleSide,
      depthWrite: false,
    });
  const ring = new T.Mesh(new T.RingGeometry(0.255, 0.297, 42), mat);
  ring.rotation.x = -Math.PI / 2;
  const delta = new T.Mesh(new T.ConeGeometry(0.056, 0.137, 3), mat);
  delta.position.z = 0.345;
  delta.rotation.x = Math.PI / 2;
  base.add(ring, delta);
  return base;
}
export function cameraMarker(camera: CameraPreset, active: boolean) {
  const obj = new T.Group();
  const color = active ? '#f8c756' : '#98aaca';
  const mat = new T.MeshStandardMaterial({ color, roughness: 0.62 });
  const box = new T.Mesh(new T.BoxGeometry(0.22, 0.165, 0.167), mat);
  const lens = new T.Mesh(new T.CylinderGeometry(0.071, 0.049, 0.101, 18), mat);
  lens.rotation.x = -Math.PI / 2;
  lens.position.z = -0.133;
  const h = Math.tan((camera.fov * Math.PI) / 360) * 0.64;
  const w = h * (camera.aspect ? ratio(camera.aspect) : 16 / 9);
  const boundary = [
    new T.Vector3(-w, -h, -0.77),
    new T.Vector3(w, -h, -0.77),
    new T.Vector3(w, h, -0.77),
    new T.Vector3(-w, h, -0.77),
  ];
  const vertices = boundary.flatMap((p, i) => [new T.Vector3(0, 0, -0.14), p, p, boundary[(i + 1) % 4]]);
  const cone = new T.LineSegments(
    new T.BufferGeometry().setFromPoints(vertices),
    new T.LineBasicMaterial({ color, transparent: true, opacity: active ? 0.77 : 0.4 }),
  );
  obj.position.set(...camera.pos);
  const eye = new T.PerspectiveCamera();
  eye.position.copy(obj.position);
  eye.lookAt(...camera.target);
  obj.quaternion.copy(eye.quaternion);
  obj.add(box, lens, cone);
  return obj;
}
export function distanceMaterial() {
  const material = new T.ShaderMaterial({
    uniforms: { span: { value: 10 }, nearPlane: { value: 0.025 } },
    vertexShader: `
     #include <common>
     #include <skinning_pars_vertex>
     varying float distanceToLens;
     void main(){
       #include <skinbase_vertex>
       #include <begin_vertex>
       #include <skinning_vertex>
       vec4 p=vec4(transformed,1.0);
       #ifdef USE_INSTANCING
         p=instanceMatrix*p;
       #endif
       vec4 eye=modelViewMatrix*p;
       distanceToLens=-eye.z;
       gl_Position=projectionMatrix*eye;
     }`,
    fragmentShader: `
     uniform float nearPlane; uniform float span; varying float distanceToLens;
     void main(){
       float grey=1.0-smoothstep(nearPlane,span,distanceToLens);
       gl_FragColor=vec4(vec3(grey),1.0);
     }`,
    side: T.DoubleSide,
  });
  return material;
}

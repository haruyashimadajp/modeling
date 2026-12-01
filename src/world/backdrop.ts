// Distant city: instanced boxes with a procedural emissive window pattern (lit fraction, warm/cool mix),
// rooftop beacons. Unlit + fog: it exists to keep the block from floating in a void.

import * as THREE from 'three/webgpu';
import { positionWorld, normalWorld, instanceIndex, hash, float, vec3, floor, fract, step, abs, select, mix, uint } from 'three/tsl';
import type { BackdropData } from '../gen/types';

export function createBackdrop(data: BackdropData): THREE.InstancedMesh {
  const n = data.boxes.length / 6;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  const mat = new THREE.MeshBasicNodeMaterial();
  const p = positionWorld;
  const nrm = normalWorld;
  const side = abs(nrm.y).lessThan(0.5);
  const u = select(abs(nrm.x).greaterThan(0.5), p.z, p.x);
  const fl = floor(p.y.div(3.2));
  const bay = floor(u.div(1.9));
  const fy = fract(p.y.div(3.2));
  const fu = fract(u.div(1.9));
  const win = step(0.32, fy).mul(step(fy, 0.78)).mul(step(0.16, fu)).mul(step(fu, 0.84));
  const seed = uint(instanceIndex).mul(uint(92821)).add(uint(fl.add(512)).mul(uint(6113))).add(uint(bay.add(4096)).mul(uint(197)));
  const r1 = hash(seed);
  const r2 = hash(seed.add(uint(17)));
  const r3 = hash(seed.add(uint(41)));
  const bldg = hash(uint(instanceIndex).mul(uint(7)).add(uint(3)));
  // Lit fraction varies per building (some nearly dead, some busy).
  const litFrac = mix(float(0.06), float(0.42), bldg);
  const lit = step(r1, litFrac);
  const warm = vec3(1.0, 0.62, 0.32);
  const cool = vec3(0.55, 0.8, 1.0);
  const sick = vec3(0.6, 1.0, 0.55);
  const col = select(r2.lessThan(0.62), warm, select(r2.lessThan(0.9), cool, sick));
  const windows = col.mul(win).mul(lit).mul(float(0.35).add(r3.mul(1.4)));
  const base = vec3(0.006, 0.007, 0.01);
  mat.colorNode = select(side, base.add(windows), base);
  mat.fog = true;
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const [x, z, w, d, h] = data.boxes.subarray(i * 6, i * 6 + 5);
    m4.makeScale(w, h, d).setPosition(x, 0, z);
    mesh.setMatrixAt(i, m4);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.name = 'backdrop';
  return mesh;
}

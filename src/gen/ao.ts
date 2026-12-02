// Per-vertex ambient occlusion baked against the collision mesh (three-mesh-bvh), in the worker.
// One set of rays gives two terms: short-range AO (hits within 6 m) and long-range sky visibility
// (upward rays that escape 30 m). The stored value is AO x mix(0.22, 1, sky), so alley floors and the
// courtyard bottom go blue-black under the ambient while open roofs stay lit. GTAO adds small scale later.

import { BufferAttribute, BufferGeometry, Ray, Vector3, DoubleSide } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { ChunkData } from './types';
import { hash3f } from './rng';
import { dsin, dcos, dhypot } from './dmath';

const DIRS = 12;
const MAX_D = 6;
const SKY_D = 30;

export function buildColliderBVH(collider: Float32Array): MeshBVH {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(collider, 3));
  return new MeshBVH(geo);
}

export function bakeAO(chunks: ChunkData[], bvh: MeshBVH, onProgress?: (f: number) => void): void {
  // Fixed cosine-weighted hemisphere directions (z-up), rotated per vertex by a hashed angle.
  const base: [number, number, number][] = [];
  for (let i = 0; i < DIRS; i++) {
    const u = (i + 0.5) / DIRS;
    const r = Math.sqrt(u);
    const phi = i * 2.39996323;
    base.push([r * dcos(phi), r * dsin(phi), Math.sqrt(1 - u)]);
  }
  const ray = new Ray();
  const o = new Vector3();
  const d = new Vector3();
  const cache = new Map<string, [number, number]>();
  let done = 0;
  const total = chunks.reduce((s, c) => s + c.position.length / 3, 0);
  for (const c of chunks) {
    const n = c.position.length / 3;
    for (let i = 0; i < n; i++) {
      const px = c.position[i * 3];
      const py = c.position[i * 3 + 1];
      const pz = c.position[i * 3 + 2];
      const nx = c.normal[i * 3];
      const ny = c.normal[i * 3 + 1];
      const nz = c.normal[i * 3 + 2];
      const key = `${Math.round(px * 20)},${Math.round(py * 20)},${Math.round(pz * 20)},${Math.round(nx * 4)},${Math.round(ny * 4)},${Math.round(nz * 4)}`;
      let res = cache.get(key);
      if (res === undefined) {
        // Tangent frame.
        const tx = Math.abs(ny) < 0.9 ? -nz : 0;
        const ty = Math.abs(ny) < 0.9 ? 0 : nz;
        const tz = Math.abs(ny) < 0.9 ? nx : -ny;
        const tl = dhypot(tx, ty, tz) || 1;
        const t1 = [tx / tl, ty / tl, tz / tl];
        const t2 = [ny * t1[2] - nz * t1[1], nz * t1[0] - nx * t1[2], nx * t1[1] - ny * t1[0]];
        const rot = hash3f(Math.round(px * 13), Math.round(py * 13), Math.round(pz * 13)) * Math.PI * 2;
        const cr = dcos(rot);
        const sr = dsin(rot);
        o.set(px + nx * 0.03, py + ny * 0.03, pz + nz * 0.03);
        let occ = 0;
        let skyW = 0;
        let skyOpen = 0;
        for (const [bx0, by0, bz] of base) {
          const bx = bx0 * cr - by0 * sr;
          const by = bx0 * sr + by0 * cr;
          d.set(t1[0] * bx + t2[0] * by + nx * bz, t1[1] * bx + t2[1] * by + ny * bz, t1[2] * bx + t2[2] * by + nz * bz);
          ray.set(o, d);
          const up = d.y > 0.15;
          const hit = bvh.raycastFirst(ray, DoubleSide, 0, up ? SKY_D : MAX_D);
          if (hit && hit.distance < MAX_D) occ += 1 - hit.distance / MAX_D;
          if (up) {
            skyW += d.y;
            if (!hit) skyOpen += d.y;
          }
        }
        const sky = skyW > 0 ? skyOpen / skyW : 0.3;
        res = [Math.max(0, 1 - (occ / DIRS) * 1.35) * (0.22 + 0.78 * sky), sky];
        cache.set(key, res);
      }
      c.surf[i * 4 + 1] = Math.round(res[0] * 255);
      // Raw sky visibility (rain exposure for wetness). Down-facing surfaces get none.
      c.surf[i * 4 + 3] = Math.round((ny < -0.5 ? 0 : res[1]) * 255);
      done++;
    }
    onProgress?.(done / total);
  }
}

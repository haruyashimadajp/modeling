// Stage 9: colliders + static walkability check of the route against the collision mesh.
// (The dynamic check - the real controller walking the route - lives in tools/test-gen.ts.)

import { Ray, Vector3, DoubleSide } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { Vec3 } from './types';
import { dhypot } from './dmath';

export interface RouteIssue {
  segment: number;
  at: Vec3;
  problem: string;
}

/** Walk each route segment in 0.25 m steps: ground must exist within step height, nothing may block at body height. */
export function checkRoute(route: Vec3[], bvh: MeshBVH): RouteIssue[] {
  const issues: RouteIssue[] = [];
  const ray = new Ray();
  const o = new Vector3();
  const down = new Vector3(0, -1, 0);
  const dir = new Vector3();
  const groundAt = (x: number, y: number, z: number) => {
    o.set(x, y + 0.6, z);
    ray.set(o, down);
    const hit = bvh.raycastFirst(ray, DoubleSide, 0, 2.0);
    return hit ? hit.point.y : null;
  };
  let lastY = groundAt(route[0].x, route[0].y, route[0].z) ?? route[0].y;
  for (let i = 0; i + 1 < route.length; i++) {
    const a = route[i];
    const b = route[i + 1];
    const len = dhypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len / 0.25));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const yGuess = Math.max(lastY, a.y + (b.y - a.y) * t);
      const g = groundAt(x, yGuess, z);
      if (g === null) {
        issues.push({ segment: i, at: { x, y: yGuess, z }, problem: 'no ground' });
        break;
      }
      if (g - lastY > 0.4) {
        issues.push({ segment: i, at: { x, y: g, z }, problem: `step up ${(g - lastY).toFixed(2)} m` });
        break;
      }
      // Body clearance: horizontal rays at knee, chest and head height from the previous sample.
      const px = a.x + (b.x - a.x) * ((k - 1) / n);
      const pz = a.z + (b.z - a.z) * ((k - 1) / n);
      const dx = x - px;
      const dz = z - pz;
      const dl = dhypot(dx, dz);
      if (dl > 1e-4) {
        // Capsule width: rays along the centreline and both shoulders (radius 0.25 of the 0.3 m capsule).
        const ux = dx / dl;
        const uz = dz / dl;
        dir.set(ux, 0, uz);
        let blocked = false;
        for (const hgt of [0.5, 1.2, 1.75]) {
          for (const side of [0, 0.25, -0.25]) {
            o.set(px - uz * side, lastY + hgt, pz + ux * side);
            ray.set(o, dir);
            if (bvh.raycastFirst(ray, DoubleSide, 0, dl + 0.3)) {
              issues.push({ segment: i, at: { x, y: lastY + hgt, z }, problem: `blocked at ${hgt} m (offset ${side})` });
              blocked = true;
              break;
            }
          }
          if (blocked) break;
        }
        if (issues.length && issues[issues.length - 1].segment === i) break;
      }
      lastY = g;
    }
  }
  return issues;
}

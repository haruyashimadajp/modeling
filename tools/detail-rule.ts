// PLAN §3.4 detail rule, automated (test:gen): at every eye-level viewpoint, at least 30 distinct readable objects
// within 5 m. The generator registers readable objects in CityData.objects (builder.ts OBJ kinds: a point, or a
// segment for linear things such as pipes and cables). An object counts for a viewpoint when its closest point is
// within 5 m of the eye, inside the view frustum (16:9 at the viewpoint's fov), and the eye can see it: a collider
// raycast from the eye must not hit anything more than SLACK before the point (objects sit on walls and inside their
// own invisible colliders). Viewpoints with no eye-level standing position (rooftop overlook, bridge) are still
// counted and reported, but the rule is enforced only at the eye-level ones listed in EYE_LEVEL.
import { Ray, Vector3, DoubleSide } from 'three';
import { CollisionWorld } from '../src/player/collision';
import type { CityData, Viewpoint } from '../src/gen/types';
import { OBJ } from '../src/gen/builder';

export const DETAIL_RADIUS = 5;
export const DETAIL_MIN = 30;
const SLACK = 0.45;
const KIND_NAME: Record<number, string> = Object.fromEntries(Object.entries(OBJ).map(([k, v]) => [v, k]));

export interface DetailCount {
  view: string;
  count: number;
  byKind: Record<string, number>;
}

function closestOnSegment(e: Vector3, a: Vector3, b: Vector3, out: Vector3): Vector3 {
  const ab = b.clone().sub(a);
  const l2 = ab.lengthSq();
  const t = l2 > 1e-8 ? Math.min(1, Math.max(0, e.clone().sub(a).dot(ab) / l2)) : 0;
  return out.copy(a).addScaledVector(ab, t);
}

/** Camera-space test (the camera looks down -z after yaw, then pitch), 16:9. */
function inFrustum(v: Viewpoint, p: Vector3): boolean {
  const fy = Math.tan((v.fov * Math.PI) / 360);
  const fx = fy * (16 / 9);
  const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
  const dx = p.x - v.pos.x, dy = p.y - v.pos.y, dz = p.z - v.pos.z;
  const x1 = cy * dx - sy * dz;
  const z1 = sy * dx + cy * dz;
  const y2 = cp * dy + sp * z1;
  const z2 = -sp * dy + cp * z1;
  if (z2 >= -0.05) return false;
  return Math.abs(x1 / -z2) < fx && Math.abs(y2 / -z2) < fy;
}

export function countDetail(city: CityData, world?: CollisionWorld): DetailCount[] {
  const bvh = (world ?? new CollisionWorld(city.collider)).bvh;
  const ray = new Ray();
  const out: DetailCount[] = [];
  const a = new Vector3(), b = new Vector3(), p = new Vector3(), d = new Vector3();
  const o = city.objects;
  for (const v of city.viewpoints) {
    const eye = new Vector3(v.pos.x, v.pos.y, v.pos.z);
    const byKind: Record<string, number> = {};
    let count = 0;
    for (let i = 0; i < o.length; i += 7) {
      a.set(o[i + 1], o[i + 2], o[i + 3]);
      b.set(o[i + 4], o[i + 5], o[i + 6]);
      // A segment's visible part: its closest point to the eye, or (if that one is off screen) its sample points.
      let seen = false;
      const n = a.distanceToSquared(b) < 1e-6 ? 1 : 9;
      const c0 = closestOnSegment(eye, a, b, p).clone();
      const cand = [c0];
      if (n > 1) for (let k = 0; k < n; k++) cand.push(a.clone().lerp(b, k / (n - 1)));
      for (const q of cand) {
        const dist = q.distanceTo(eye);
        if (dist > DETAIL_RADIUS || !inFrustum(v, q)) continue;
        d.copy(q).sub(eye).normalize();
        ray.set(eye, d);
        const hit = bvh.raycastFirst(ray, DoubleSide, 0, dist);
        if (!hit || hit.distance > dist - SLACK) {
          seen = true;
          break;
        }
      }
      if (!seen) continue;
      count++;
      const k = KIND_NAME[o[i]] ?? String(o[i]);
      byKind[k] = (byKind[k] ?? 0) + 1;
    }
    out.push({ view: v.name, count, byKind });
  }
  return out;
}

/** Viewpoints where a person stands at eye level (the rule's scope). */
export const EYE_LEVEL = ['entry', 'market', 'stairwell', 'courtyard', 'collapse', 'rooftop', 'bridge'];

// Capsule collision and ground probing against the dedicated collision mesh (three-mesh-bvh).
// Pure CPU code on `three` core math: runs in the browser and in Node (walk test). No per-call allocations.

import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Line3, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { ExtendedTriangle } from 'three-mesh-bvh';

export class CollisionWorld {
  readonly bvh: MeshBVH;
  private seg = new Line3();
  private box = new Box3();
  private triPoint = new Vector3();
  private capPoint = new Vector3();
  private dir = new Vector3();
  private ray = new Ray();
  private down = new Vector3(0, -1, 0);
  private push = new Vector3();
  private radius = 0;
  private moved = false;
  private readonly boundsCb = (b: Box3) => b.intersectsBox(this.box);
  private readonly triCb = (tri: ExtendedTriangle) => {
    const d = tri.closestPointToSegment(this.seg, this.triPoint, this.capPoint);
    if (d < this.radius) {
      const depth = this.radius - d;
      const dir = this.dir.subVectors(this.capPoint, this.triPoint);
      if (dir.lengthSq() < 1e-10) return false;
      dir.normalize();
      this.seg.start.addScaledVector(dir, depth);
      this.seg.end.addScaledVector(dir, depth);
      this.push.addScaledVector(dir, depth);
      this.moved = true;
    }
    return false;
  };
  private readonly query = { intersectsBounds: this.boundsCb, intersectsTriangle: this.triCb };

  constructor(soup: Float32Array) {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(soup, 3));
    this.bvh = new MeshBVH(geo);
  }

  /**
   * Push a vertical capsule (segment yA..yB at x/z, radius r) out of geometry. Returns the correction applied
   * (written to `out`). Iterates a few times for corners.
   */
  resolveCapsule(x: number, yA: number, yB: number, z: number, r: number, out: Vector3): Vector3 {
    out.set(0, 0, 0);
    this.radius = r;
    for (let iter = 0; iter < 4; iter++) {
      this.seg.start.set(x + out.x, yA + out.y, z + out.z);
      this.seg.end.set(x + out.x, yB + out.y, z + out.z);
      this.box.makeEmpty();
      this.box.expandByPoint(this.seg.start);
      this.box.expandByPoint(this.seg.end);
      this.box.expandByScalar(r);
      this.moved = false;
      this.push.set(0, 0, 0);
      this.bvh.shapecast(this.query as never);
      if (!this.moved) break;
      out.add(this.push);
    }
    return out;
  }

  /** Highest ground hit below (x, yFrom, z) within maxDist, or null. */
  ground(x: number, yFrom: number, z: number, maxDist: number): number | null {
    this.ray.origin.set(x, yFrom, z);
    this.ray.direction.copy(this.down);
    const hit = this.bvh.raycastFirst(this.ray, DoubleSide, 0, maxDist);
    return hit ? hit.point.y : null;
  }
}

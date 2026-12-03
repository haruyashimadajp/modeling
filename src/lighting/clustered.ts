// All generated lights as real point lights, shaded by three r187's ClusteredLighting (Forward+ clustered
// shading: per-cluster light lists built in compute, the fragment loop only visits its cluster's lights).
// The planar reflector's nested render gets its own cluster grid (ClusteredLighting handles nesting).
// Shadow-casting lights stay on the default per-material path (ClusteredLightsNode skips castShadow lights).

import * as THREE from 'three/webgpu';
import type { Light } from '../gen/types';

/** ClusteredLighting capacity (src/core/renderer.ts). Lights beyond it are dropped silently by three. */
export const MAX_CLUSTERED_LIGHTS = 512;

export class ClusteredCityLights {
  readonly lights: THREE.PointLight[] = [];

  /** @param otherClustered other non-shadow lights in the scene (e.g. hero spots without shadows) that also count. */
  constructor(all: Light[], scene: THREE.Scene, scale = 1, otherClustered = 0) {
    const n = all.length + otherClustered;
    if (n > MAX_CLUSTERED_LIGHTS) console.warn(`${n} lights > ClusteredLighting capacity ${MAX_CLUSTERED_LIGHTS}: the rest are not shaded`);
    for (const src of all) {
      const l = new THREE.PointLight(new THREE.Color(src.color[0], src.color[1], src.color[2]), src.intensity * scale, src.distance, 2);
      l.position.set(src.pos.x, src.pos.y, src.pos.z);
      l.castShadow = false;
      l.matrixAutoUpdate = false;
      l.updateMatrix();
      scene.add(l);
      this.lights.push(l);
    }
  }

  /** Lights whose range sphere intersects the camera frustum (for reporting). */
  countInView(camera: THREE.PerspectiveCamera): number {
    camera.updateMatrixWorld();
    const f = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem,
      camera.reversedDepth,
    );
    const s = new THREE.Sphere();
    let n = 0;
    for (const l of this.lights) {
      s.center.copy(l.position);
      s.radius = l.distance;
      if (f.intersectsSphere(s)) n++;
    }
    return n;
  }
}

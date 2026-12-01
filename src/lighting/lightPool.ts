// Phase 1 light budget: a fixed pool of point lights (count = preset.maxLights, so shaders never recompile)
// re-assigned to the most relevant generated lights around the camera. Phase 4 replaces this with
// clustered lighting for hundreds of lights.

import * as THREE from 'three/webgpu';
import type { Light } from '../gen/types';

export class LightPool {
  readonly lights: THREE.PointLight[] = [];
  private last = new THREE.Vector3(1e9, 0, 0);
  private order: number[] = [];

  constructor(private all: Light[], size: number, scene: THREE.Scene, private scale = 1) {
    const n = Math.min(size, all.length);
    for (let i = 0; i < n; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 10, 2);
      l.castShadow = false;
      scene.add(l);
      this.lights.push(l);
    }
    this.order = all.map((_, i) => i);
  }

  update(cam: THREE.Vector3, force = false): void {
    if (!force && cam.distanceToSquared(this.last) < 4) return;
    this.last.copy(cam);
    const score = (l: Light) => {
      const dx = l.pos.x - cam.x;
      const dy = (l.pos.y - cam.y) * 1.5;
      const dz = l.pos.z - cam.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      return (l.priority * l.intensity * l.distance * l.distance) / (1 + d2);
    };
    this.order.sort((a, b) => score(this.all[b]) - score(this.all[a]));
    for (let i = 0; i < this.lights.length; i++) {
      const src = this.all[this.order[i]];
      const l = this.lights[i];
      l.position.set(src.pos.x, src.pos.y, src.pos.z);
      l.color.setRGB(src.color[0], src.color[1], src.color[2]);
      l.intensity = src.intensity * this.scale;
      l.distance = src.distance;
    }
  }
}

// Phase 1 light budget: a fixed pool of point lights (count = preset.maxLights, so shaders never recompile)
// assigned to the most relevant generated lights around the camera. Slots are stable (a light that stays
// selected keeps its slot) and swaps fade over ~0.3 s instead of popping. Phase 4 replaces this with
// clustered lighting for hundreds of lights.

import * as THREE from 'three/webgpu';
import type { Light } from '../gen/types';

const FADE = 0.3; // s

export class LightPool {
  readonly lights: THREE.PointLight[] = [];
  private last = new THREE.Vector3(1e9, 0, 0);
  private order: Int32Array;
  private scores: Float32Array;
  /** Source light index currently shown by each slot (-1 = none) and the one it should switch to. */
  private cur: Int32Array;
  private want: Int32Array;
  private level: Float32Array;
  private first = true;
  private lastDir = new THREE.Vector3(0, 0, 0);
  private dir = new THREE.Vector3();
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private chosen: Uint8Array;
  private kept: Uint8Array;

  constructor(private all: Light[], size: number, scene: THREE.Scene, private scale = 1) {
    const n = Math.min(size, all.length);
    for (let i = 0; i < n; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 10, 2);
      l.castShadow = false;
      scene.add(l);
      this.lights.push(l);
    }
    this.order = new Int32Array(all.length).map((_, i) => i);
    this.scores = new Float32Array(all.length);
    this.cur = new Int32Array(n).fill(-1);
    this.want = new Int32Array(n).fill(-1);
    this.level = new Float32Array(n);
    this.chosen = new Uint8Array(all.length);
    this.kept = new Uint8Array(all.length);
  }

  update(camera: THREE.PerspectiveCamera, dt: number): void {
    const cam = camera.position;
    camera.getWorldDirection(this.dir);
    // Reselect after moving 2 m or turning ~20 degrees.
    if (this.first || cam.distanceToSquared(this.last) > 4 || this.dir.dot(this.lastDir) < 0.94) {
      camera.updateMatrixWorld();
      this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.m4, camera.coordinateSystem, camera.reversedDepth);
      this.lastDir.copy(this.dir);
      this.select(cam);
    }
    const immediate = this.first || dt <= 0;
    this.first = false;
    const step = immediate ? 1 : dt / FADE;
    for (let i = 0; i < this.lights.length; i++) {
      if (this.cur[i] !== this.want[i]) {
        // Fade out, switch, fade in.
        this.level[i] = immediate ? 0 : Math.max(0, this.level[i] - step);
        if (this.level[i] <= 0) {
          this.cur[i] = this.want[i];
          this.apply(i);
        }
      } else if (this.level[i] < 1) this.level[i] = Math.min(1, this.level[i] + step);
      const src = this.cur[i] >= 0 ? this.all[this.cur[i]] : null;
      this.lights[i].intensity = src ? src.intensity * this.scale * this.level[i] : 0;
    }
  }

  private apply(i: number): void {
    const k = this.cur[i];
    if (k < 0) return;
    const src = this.all[k];
    const l = this.lights[i];
    l.position.set(src.pos.x, src.pos.y, src.pos.z);
    l.color.setRGB(src.color[0], src.color[1], src.color[2]);
    l.distance = src.distance;
  }

  private readonly cmp = (a: number, b: number) => this.scores[b] - this.scores[a];

  private select(cam: THREE.Vector3): void {
    this.last.copy(cam);
    const all = this.all;
    for (let i = 0; i < all.length; i++) {
      const l = all[i];
      // A light whose range sphere misses the frustum can't touch a visible pixel.
      this.sphere.center.set(l.pos.x, l.pos.y, l.pos.z);
      this.sphere.radius = l.distance;
      if (!this.frustum.intersectsSphere(this.sphere)) {
        this.scores[i] = 0;
        continue;
      }
      const dx = l.pos.x - cam.x;
      const dy = l.pos.y - cam.y;
      const dz = l.pos.z - cam.z;
      const outside = Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - l.distance);
      this.scores[i] = (l.priority * l.intensity) / (1 + outside * outside);
    }
    this.order.sort(this.cmp);
    const n = this.lights.length;
    // Keep slots whose light is still selected (wanted, or still showing while fading out); give freed slots to
    // newcomers. Preallocated flag arrays, no Sets.
    const chosen = this.chosen;
    const kept = this.kept;
    chosen.fill(0);
    kept.fill(0);
    for (let i = 0; i < n; i++) chosen[this.order[i]] = 1;
    for (let i = 0; i < n; i++) {
      const w = this.want[i];
      const c = this.cur[i];
      if (w >= 0 && chosen[w] && !kept[w]) kept[w] = 1;
      else if (c >= 0 && chosen[c] && !kept[c]) {
        // The light this slot is fading out is wanted again: keep it here instead of duplicating it elsewhere.
        this.want[i] = c;
        kept[c] = 1;
      } else this.want[i] = -1;
    }
    let slot = 0;
    for (let j = 0; j < n; j++) {
      const k = this.order[j];
      if (kept[k]) continue;
      while (slot < n && this.want[slot] >= 0) slot++;
      if (slot >= n) break;
      this.want[slot] = k;
    }
  }
}

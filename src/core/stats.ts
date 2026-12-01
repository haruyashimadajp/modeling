// On-screen stats overlay (?debug=1): fps, frame ms, GPU ms, draw calls, triangles, light count.

import type * as THREE from 'three/webgpu';

export class StatsOverlay {
  private el: HTMLDivElement;
  private frames = 0;
  private acc = 0;
  private fps = 0;
  private frameMs = 0;
  private gpuMs: number | null = null;
  private lastUpdate = 0;
  private pendingGpu = false;
  extra: Record<string, string | number> = {};

  constructor(private renderer: THREE.WebGPURenderer, private backend: string, private presetName: string) {
    this.el = document.createElement('div');
    this.el.id = 'stats';
    document.body.appendChild(this.el);
  }

  frame(dtMs: number, lightCount: number): void {
    this.frames++;
    this.acc += dtMs;
    const now = performance.now();
    if (!this.pendingGpu && (this.renderer.backend as unknown as { trackTimestamp?: boolean }).trackTimestamp) {
      this.pendingGpu = true;
      this.renderer
        .resolveTimestampsAsync('render')
        .then((ms) => {
          if (typeof ms === 'number' && ms > 0) this.gpuMs = ms;
        })
        .catch(() => undefined)
        .finally(() => {
          this.pendingGpu = false;
        });
    }
    if (now - this.lastUpdate < 500) return;
    this.fps = (this.frames * 1000) / Math.max(1, this.acc);
    this.frameMs = this.acc / Math.max(1, this.frames);
    this.frames = 0;
    this.acc = 0;
    this.lastUpdate = now;
    const info = this.renderer.info.render;
    const lines = [
      `${this.backend} · ${this.presetName}`,
      `fps ${this.fps.toFixed(1)}  (${this.frameMs.toFixed(1)} ms)`,
      `gpu ${this.gpuMs === null ? 'n/a' : this.gpuMs.toFixed(2) + ' ms'}`,
      `draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(1)}k`,
      `lights ${lightCount}`,
      ...Object.entries(this.extra).map(([k, v]) => `${k} ${v}`),
    ];
    this.el.textContent = lines.join('\n');
  }
}

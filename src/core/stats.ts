// On-screen stats overlay (?debug=1): fps, frame ms, GPU ms (render + compute), draw calls, triangles, lights.
// Per-pass GPU timings are Phase 8.

import type * as THREE from 'three/webgpu';

export class StatsOverlay {
  private el: HTMLDivElement;
  private frames = 0;
  private acc = 0;
  private fps = 0;
  private frameMs = 0;
  private gpuMs: { render: number | null; compute: number | null } = { render: null, compute: null };
  private lastUpdate = 0;
  private pending = false;
  extra: Record<string, string | number> = {};

  constructor(private renderer: THREE.WebGPURenderer, private backend: string, private presetName: string) {
    this.el = document.createElement('div');
    this.el.id = 'stats';
    document.body.appendChild(this.el);
  }

  private get tracking(): boolean {
    return (this.renderer.backend as unknown as { trackTimestamp?: boolean }).trackTimestamp === true;
  }

  frame(dtMs: number, lightCount: number): void {
    this.frames++;
    this.acc += dtMs;
    const now = performance.now();
    if (!this.pending && this.tracking) {
      this.pending = true;
      Promise.all([
        this.renderer.resolveTimestampsAsync('render').catch(() => undefined),
        this.renderer.resolveTimestampsAsync('compute').catch(() => undefined),
      ])
        .then(([r, c]) => {
          if (typeof r === 'number' && r > 0) this.gpuMs.render = r;
          if (typeof c === 'number' && c > 0) this.gpuMs.compute = c;
        })
        .finally(() => {
          this.pending = false;
        });
    }
    if (now - this.lastUpdate < 500) return;
    this.fps = (this.frames * 1000) / Math.max(1, this.acc);
    this.frameMs = this.acc / Math.max(1, this.frames);
    this.frames = 0;
    this.acc = 0;
    this.lastUpdate = now;
    const info = this.renderer.info.render;
    const g = (v: number | null) => (v === null ? 'n/a' : v.toFixed(2) + ' ms');
    const lines = [
      `${this.backend} · ${this.presetName} · ${this.renderer.domElement.width}x${this.renderer.domElement.height}`,
      `fps ${this.fps.toFixed(1)}  (${this.frameMs.toFixed(1)} ms)`,
      `gpu render ${g(this.gpuMs.render)}  compute ${g(this.gpuMs.compute)}`,
      `draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(1)}k`,
      `lights ${lightCount}`,
      ...Object.entries(this.extra).map(([k, v]) => `${k} ${v}`),
    ];
    this.el.textContent = lines.join('\n');
  }
}

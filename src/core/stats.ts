// On-screen stats overlay (?debug=1): fps, frame ms, GPU ms per frame (total and per pass), draw calls, triangles,
// lights.
//
// GPU timing: r187 records one timestamp pair per render / compute call, keyed `r:<call>:<contextId>:f<frame>`,
// and resolveTimestampsAsync() returns a total over everything recorded since the previous resolve. We resolve
// only when the previous resolve has finished, so that total spans several frames (the Phase 2 overlay showed
// that sum: 282 ms at Medium). Instead, an InspectorBase subclass (r187's hook for exactly this; its full UI is
// examples/jsm/inspector/Inspector.js) notes each call's uid with a pass label, and after a resolve each uid's
// duration (backend.getTimestamp) is summed per label and divided by the number of frames those uids span.

import { InspectorBase } from 'three/webgpu';
import type * as THREE from 'three/webgpu';

type Rec = { uid: string; label: string };

/** Pass label from what three names its renders: post-effect quads, the reflector's scene suffix, render targets. */
function labelOf(scene: { name?: string; isScene?: boolean; isQuadMesh?: boolean }, rt: THREE.RenderTarget | null): string {
  const n = scene.name ?? '';
  if (n.includes('[ Reflector ]')) return 'planar refl';
  if (n.startsWith('SSR')) return 'ssr';
  if (n === 'AO') return 'gtao';
  if (n.startsWith('Bloom')) return 'bloom';
  if (n === 'TRAA') return 'traa';
  if (scene.isScene) {
    if (rt && rt.texture?.name === 'output') return 'scene';
    if (rt && rt.texture?.name === 'ShadowMap') return 'shadow';
    return 'scene (other)';
  }
  if (!rt) return 'output';
  return 'post (other)';
}

class PassTimer extends InspectorBase {
  recs: Rec[] = [];
  override beginRender(uid: string, scene: never, _camera: never, renderTarget: THREE.RenderTarget | null): void {
    this.recs.push({ uid, label: labelOf(scene as unknown as { name?: string }, renderTarget) });
  }
  override beginCompute(uid: string): void {
    this.recs.push({ uid, label: 'compute' });
  }
}

const ORDER = ['scene', 'shadow', 'planar refl', 'ssr', 'gtao', 'bloom', 'traa', 'output', 'compute', 'scene (other)', 'post (other)'];

export class StatsOverlay {
  private el: HTMLDivElement;
  private frames = 0;
  private acc = 0;
  private fps = 0;
  private frameMs = 0;
  private gpuTotal: number | null = null;
  private passes = new Map<string, number>();
  private lastUpdate = 0;
  private pending = false;
  private timer: PassTimer | null = null;
  private gen = 0;
  extra: Record<string, string | number> = {};

  constructor(private renderer: THREE.WebGPURenderer, private backend: string, private presetName: string) {
    this.el = document.createElement('div');
    this.el.id = 'stats';
    document.body.appendChild(this.el);
    if (this.tracking) {
      this.timer = new PassTimer();
      renderer.inspector = this.timer;
    }
  }

  private get tracking(): boolean {
    return (this.renderer.backend as unknown as { trackTimestamp?: boolean }).trackTimestamp === true;
  }

  /** Forget the running per-pass averages (after an A/B toggle). */
  resetPasses(): void {
    this.passes.clear();
    this.gpuTotal = null;
    this.gen++; // results of a resolve already in flight belong to the old configuration
    if (this.timer) this.timer.recs = [];
  }

  private resolve(): void {
    const timer = this.timer!;
    const recs = timer.recs;
    timer.recs = [];
    this.pending = true;
    const gen = this.gen;
    const be = this.renderer.backend as unknown as { getTimestamp(uid: string): number; timestampQueryPool: Record<string, { timestamps: Map<string, number> }> };
    Promise.all([
      this.renderer.resolveTimestampsAsync('render').catch(() => undefined),
      this.renderer.resolveTimestampsAsync('compute').catch(() => undefined),
    ])
      .then(() => {
        if (gen !== this.gen) return;
        const seen = new Set<string>();
        const frames = new Set<string>();
        const sum = new Map<string, number>();
        for (const r of recs) {
          if (seen.has(r.uid)) continue; // a uid that repeats within the window was measured once
          seen.add(r.uid);
          const pool = be.timestampQueryPool[r.uid.startsWith('c:') ? 'compute' : 'render'];
          const d = pool?.timestamps.get(r.uid);
          if (typeof d !== 'number') continue;
          frames.add(r.uid.slice(r.uid.lastIndexOf(':f') + 2));
          sum.set(r.label, (sum.get(r.label) ?? 0) + d);
        }
        if (frames.size === 0) return;
        let total = 0;
        // Exponential smoothing so the readout is stable; reset on A/B toggles.
        for (const [k, v] of sum) {
          const perFrame = v / frames.size;
          total += perFrame;
          const prev = this.passes.get(k);
          this.passes.set(k, prev === undefined ? perFrame : prev * 0.8 + perFrame * 0.2);
        }
        this.gpuTotal = this.gpuTotal === null ? total : this.gpuTotal * 0.8 + total * 0.2;
      })
      .finally(() => {
        this.pending = false;
      });
  }

  frame(dtMs: number, lightCount: number): void {
    this.frames++;
    this.acc += dtMs;
    const now = performance.now();
    if (this.timer && !this.pending && this.timer.recs.length > 0) this.resolve();
    if (now - this.lastUpdate < 500) return;
    this.fps = (this.frames * 1000) / Math.max(1, this.acc);
    this.frameMs = this.acc / Math.max(1, this.frames);
    this.frames = 0;
    this.acc = 0;
    this.lastUpdate = now;
    const info = this.renderer.info.render;
    const passLines = [...this.passes.entries()]
      .sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]))
      .map(([k, v]) => `  ${k.padEnd(13)} ${v.toFixed(2)} ms`);
    const lines = [
      `${this.backend} · ${this.presetName} · ${this.renderer.domElement.width}x${this.renderer.domElement.height}`,
      `fps ${this.fps.toFixed(1)}  (${this.frameMs.toFixed(1)} ms)`,
      `gpu ${this.gpuTotal === null ? 'n/a' : this.gpuTotal.toFixed(2) + ' ms / frame'}`,
      ...passLines,
      `draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(1)}k`,
      `lights ${lightCount}`,
      ...Object.entries(this.extra).map(([k, v]) => `${k} ${v}`),
    ];
    this.el.textContent = lines.join('\n');
  }
}

// Distant city outside the footprint (PLAN.md §3.1): rings of boxes whose emissive window pattern is
// generated in the material. A near row faces the block across the street; density thins with distance.

import { Rng } from './rng';
import type { BackdropData, Layout } from './types';
import { HALF } from './types';

export function generateBackdrop(layout: Layout, density: number): BackdropData {
  const rng = Rng.forStage(layout.seed, 'backdrop');
  const out: number[] = [];
  const st = layout.street;
  const push = (x: number, z: number, w: number, d: number, h: number) => out.push(x, z, w, d, h, rng.next());
  // Near row across the street.
  for (let x = -90; x < 90; ) {
    const w = rng.range(7, 16);
    push(x + w / 2, st.z1 + 1 + rng.range(4, 7), w - rng.range(0.6, 2.4), rng.range(9, 14), rng.range(14, 55));
    x += w;
  }
  // Ring blocks around the other three sides, beyond a 6-9 m street.
  const ring = (inner: number, outer: number, count: number, hMin: number, hMax: number) => {
    let placed = 0;
    for (let guard = 0; guard < count * 12 && placed < count; guard++) {
      // Rejection-sample the annulus without trig (Math.sin/cos rounding may differ between JS engines).
      const x = rng.range(-outer, outer);
      const z = rng.range(-outer, outer);
      const r = Math.sqrt(x * x + z * z);
      if (r < inner || r > outer) continue;
      if (Math.abs(x) < HALF + 9 && Math.abs(z) < HALF + 9) continue;
      if (z > st.z0 - 2 && z < st.z1 + 18 && Math.abs(x) < 95) continue; // street + near row
      const w = rng.range(8, 22);
      const d = rng.range(8, 22);
      const far = (r - inner) / (outer - inner);
      push(x, z, w, d, rng.range(hMin, hMax) * (0.8 + far * 0.6));
      placed++;
    }
  };
  ring(34, 80, Math.round(70 * density), 10, 34);
  ring(80, 220, Math.round(160 * density), 22, 95);
  ring(220, 520, Math.round(200 * density), 40, 190);
  return { boxes: new Float32Array(out) };
}

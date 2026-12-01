// Stage 2: massing. Heights, setbacks (tiers), and the collapse cut of the dead tower.

import { Rng } from './rng';
import type { Dir, Layout, Rect, Tower } from './types';
import { FLOOR_H, rectW, rectD } from './types';

export function generateMassing(layout: Layout): void {
  const rng = Rng.forStage(layout.seed, 'massing');
  const S = layout.towers[layout.stairId];
  const C = layout.towers[layout.collapseId];
  const court = layout.courtyard.rect;
  const sx = (court.x0 + court.x1) / 2;

  for (const t of layout.towers) {
    t.tiers = [];
    let rect: Rect = { ...t.rect };
    let y0 = 0;
    const canSetback = t.floors >= 12 && t.role !== 'rooftop' && t.role !== 'collapse';
    const setbacks: number[] = [];
    if (canSetback && rng.chance(0.65)) setbacks.push(Math.round(t.floors * rng.range(0.55, 0.8)));
    if (canSetback && t.role === 'tall' && rng.chance(0.6)) setbacks.push(Math.round(t.floors * rng.range(0.82, 0.92)));
    setbacks.sort((a, b) => a - b);
    for (const f of setbacks) {
      if (t.role === 'stair' && f <= layoutBridgeFloorGuess(layout) + 1) continue;
      if (f <= 1 || f >= t.floors - 1) continue;
      t.tiers.push({ rect, y0, y1: f * FLOOR_H });
      y0 = f * FLOOR_H;
      // Inset one or two sides by 1.2-2.4 m. The stair tower keeps its core faces straight.
      const sides: Dir[] = ['N', 'S', 'E', 'W'];
      const forbidden: Dir[] = t === S ? ['N', sx > (t.rect.x0 + t.rect.x1) / 2 ? 'E' : 'W'] : [];
      const allowed = sides.filter((d) => !forbidden.includes(d));
      const n = rng.int(1, 2);
      const next = { ...rect };
      for (let i = 0; i < n; i++) {
        const d = rng.pick(allowed);
        const a = rng.pick([1.2, 1.2, 1.8, 2.4]);
        if (d === 'N') next.z0 += a;
        if (d === 'S') next.z1 -= a;
        if (d === 'W') next.x0 += a;
        if (d === 'E') next.x1 -= a;
      }
      if (rectW(next) >= 4.8 && rectD(next) >= 4.8) rect = next;
    }
    t.tiers.push({ rect, y0, y1: t.height });
  }

  // Collapse: the face toward the courtyard is sheared off. Loss grows with height, with noise,
  // and the top floors are gone entirely.
  const face: Dir = (C.rect.x0 + C.rect.x1) / 2 > sx ? 'W' : 'E';
  const depth = rectW(C.rect);
  const loss: number[] = [];
  const intactFloors = Math.max(8, C.floors - rng.int(3, 6));
  for (let f = 0; f <= C.floors; f++) {
    const h = f / C.floors;
    if (f > intactFloors) {
      loss.push(Infinity);
      continue;
    }
    // Ground floor keeps most of its slab; the cut deepens upward in a ragged diagonal.
    const base = f === 0 ? 0 : 1.2 + h * depth * 0.55;
    const l = Math.min(depth - 2.4, Math.max(f === 0 ? 0 : 0.6, base + rng.range(-1.2, 1.8)));
    loss.push(rng.snap(l, 0.6));
  }
  C.collapse = { face, loss, intactFloors };
  C.dead = 0.9;
}

/** The bridge floor equals the rooftop tower's floor count (its roof is the bridge landing). */
function layoutBridgeFloorGuess(layout: Layout): number {
  return layout.towers[layout.rooftopId].floors;
}

export function towerAt(layout: Layout, x: number, z: number): Tower | null {
  for (const t of layout.towers) if (x >= t.rect.x0 && x <= t.rect.x1 && z >= t.rect.z0 && z <= t.rect.z1) return t;
  return null;
}

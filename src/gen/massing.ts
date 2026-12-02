// Stage 2: massing. Heights, setbacks (tiers), and the collapse cut of the dead tower.

import { Rng } from './rng';
import type { Dir, Layout, Rect, Tower } from './types';
import { rectContains } from './types';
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

  // Cantilevers / overhanging volumes on faces fronting alleys, market and courtyard: the alley becomes a
  // canyon that narrows upward. Never on the stair tower's core/catwalk faces, the collapse, or below floor 2.
  for (const f of openFaces(layout)) {
    const t = f.tower;
    if (t.role === 'collapse' || t.role === 'rooftop' || t.floors < 4) continue;
    if (t === S) continue; // stair tower keeps its door/catwalk face clear
    if (f.kind === 'courtyard' || f.kind === 'gap') continue; // these walls carry the reflected / canyon sign stacks
    const maxDepth = Math.min(1.5, Math.max(0, f.openWidth * 0.22));
    if (maxDepth < 0.6) continue;
    let a = f.a0 + rng.range(0, 1.2);
    while (a < f.a1 - 2.4) {
      const len = rng.range(2.4, 6.0);
      const a1 = Math.min(f.a1 - 0.3, a + len);
      if (a1 - a >= 2.4 && rng.chance(0.6)) {
        const f0 = rng.int(2, Math.min(4, t.floors - 2));
        const f1 = Math.min(t.floors - 1, f0 + rng.int(2, 8));
        t.cantilevers.push({
          face: f.face,
          a0: rng.snap(a, 0.6),
          a1: rng.snap(a1, 0.6),
          y0: f0 * FLOOR_H,
          y1: f1 * FLOOR_H,
          depth: rng.snap(rng.range(0.6, maxDepth), 0.3),
        });
      }
      a = a1 + rng.range(0.6, 3.0);
    }
  }
}

export interface OpenFace {
  tower: Tower;
  face: Dir;
  /** Wall plane coordinate (x for E/W faces, z for N/S faces). */
  plane: number;
  a0: number;
  a1: number;
  /** Width of the open space in front of the face (m). */
  openWidth: number;
  kind: 'alley' | 'market' | 'courtyard' | 'gap';
}

/** Tower faces that front open space (alleys, market, courtyard, bridge gap), clipped to the overlap. */
export function openFaces(layout: Layout): OpenFace[] {
  const out: OpenFace[] = [];
  const open: [Rect, OpenFace['kind']][] = [
    ...layout.alleys.map((a) => [a, 'alley'] as [Rect, OpenFace['kind']]),
    [layout.market, 'market'],
    [layout.courtyard.rect, 'courtyard'],
    [layout.bridgeGap, 'gap'],
  ];
  for (const t of layout.towers) {
    if (t.role === 'annex') continue;
    for (const [o, kind] of open) {
      const zo0 = Math.max(t.rect.z0, o.z0);
      const zo1 = Math.min(t.rect.z1, o.z1);
      const xo0 = Math.max(t.rect.x0, o.x0);
      const xo1 = Math.min(t.rect.x1, o.x1);
      const w = o.x1 - o.x0;
      const d = o.z1 - o.z0;
      if (zo1 - zo0 > 1.5 && Math.abs(t.rect.x1 - o.x0) < 1.3) out.push({ tower: t, face: 'E', plane: t.rect.x1, a0: zo0, a1: zo1, openWidth: w, kind });
      if (zo1 - zo0 > 1.5 && Math.abs(t.rect.x0 - o.x1) < 1.3) out.push({ tower: t, face: 'W', plane: t.rect.x0, a0: zo0, a1: zo1, openWidth: w, kind });
      if (xo1 - xo0 > 1.5 && Math.abs(t.rect.z1 - o.z0) < 1.3) out.push({ tower: t, face: 'S', plane: t.rect.z1, a0: xo0, a1: xo1, openWidth: d, kind });
      if (xo1 - xo0 > 1.5 && Math.abs(t.rect.z0 - o.z1) < 1.3) out.push({ tower: t, face: 'N', plane: t.rect.z0, a0: xo0, a1: xo1, openWidth: d, kind });
    }
  }
  return out;
}

/** Is (a, y) on face f covered by a cantilever? Returns its depth (0 if not). */
export function cantileverDepth(t: Tower, face: Dir, a: number, y0: number, y1: number): number {
  for (const c of t.cantilevers) {
    if (c.face === face && a > c.a0 - 0.3 && a < c.a1 + 0.3 && y1 > c.y0 - 0.3 && y0 < c.y1 + 0.3) return c.depth;
  }
  return 0;
}
export { rectContains };

/** The bridge floor equals the rooftop tower's floor count (its roof is the bridge landing). */
function layoutBridgeFloorGuess(layout: Layout): number {
  return layout.towers[layout.rooftopId].floors;
}

export function towerAt(layout: Layout, x: number, z: number): Tower | null {
  for (const t of layout.towers) if (x >= t.rect.x0 && x <= t.rect.x1 && z >= t.rect.z0 && z <= t.rect.z1) return t;
  return null;
}

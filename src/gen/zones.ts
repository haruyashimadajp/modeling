// Zone gradient (PLAN.md §3.2): an "alive" value 0..1 from height and tower.
// Ground and lower third alive, middle mixed, upper floors and roofs dead, collapsed tower dead.

import type { Layout, Tower } from './types';
import { rectContains } from './types';

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function aliveForTower(tower: Tower | null, y: number): number {
  // Global height gradient: alive below ~9 m, mixed to ~36 m, dead above ~50 m.
  let a = 1 - smoothstep(6, 48, y);
  if (tower) {
    a *= 1 - tower.dead;
    // Close to any roof, things are dead (water tanks, antennas, overgrowth).
    const toRoof = tower.height - y;
    if (toRoof < 7) a *= 0.35 + 0.65 * smoothstep(0, 7, toRoof);
  }
  return Math.min(1, Math.max(0, a));
}

export function makeAliveAt(layout: Layout): (x: number, y: number, z: number) => number {
  return (x, y, z) => {
    let best: Tower | null = null;
    for (const t of layout.towers) {
      if (rectContains(t.rect, x, z, 0.6)) {
        best = t;
        break;
      }
    }
    return aliveForTower(best, y);
  };
}

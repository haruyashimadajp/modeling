// Stage 1: layout. Tower footprints, alleys, market, courtyard, role assignment.
//
// The landmarks are guaranteed by construction: a seeded template places the open spine
// (street -> alley -> market -> sunken courtyard) and the three role towers around the courtyard
// (stair tower on one side, collapsed tower opposite, rooftop tower behind the stair tower across a gap).
// The rest of the footprint is packed with filler towers (gaps 1.2-3 m) and low annexes.
// Everything is built in a canonical frame and mirrored in x for half the seeds.

import { Rng } from './rng';
import type { Layout, Rect, Tower, TowerRole } from './types';
import { FLOOR_H, HALF, rectW, rectD } from './types';

const CELL = 0.6;
const N = Math.round((HALF * 2) / CELL); // 80

class Grid {
  cells = new Uint8Array(N * N);
  idx(x: number, z: number): [number, number] {
    return [Math.round((x + HALF) / CELL), Math.round((z + HALF) / CELL)];
  }
  block(r: Rect, margin = 0): void {
    const [ix0, iz0] = this.idx(r.x0 - margin, r.z0 - margin);
    const [ix1, iz1] = this.idx(r.x1 + margin, r.z1 + margin);
    for (let iz = Math.max(0, iz0); iz < Math.min(N, iz1); iz++)
      for (let ix = Math.max(0, ix0); ix < Math.min(N, ix1); ix++) this.cells[iz * N + ix] = 1;
  }
  /** Largest free rectangle (maximal-rectangle via histograms). Returns cells. */
  largest(minCells: number): { ix: number; iz: number; w: number; d: number } | null {
    const h = new Int32Array(N);
    let best: { ix: number; iz: number; w: number; d: number } | null = null;
    let bestScore = 0;
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) h[ix] = this.cells[iz * N + ix] ? 0 : h[ix] + 1;
      // For every bar, expand left/right while height >= bar height.
      for (let ix = 0; ix < N; ix++) {
        const hh = h[ix];
        if (hh < minCells) continue;
        let l = ix;
        while (l > 0 && h[l - 1] >= hh) l--;
        let r = ix;
        while (r < N - 1 && h[r + 1] >= hh) r++;
        const w = r - l + 1;
        if (w < minCells) continue;
        // Prefer squarer, larger lots: score by area with a mild aspect penalty.
        const aspect = Math.max(w, hh) / Math.min(w, hh);
        const score = w * hh / Math.sqrt(aspect);
        if (score > bestScore) {
          bestScore = score;
          best = { ix: l, iz: iz - hh + 1, w, d: hh };
        }
      }
    }
    return best;
  }
}

function cellsToRect(c: { ix: number; iz: number; w: number; d: number }): Rect {
  return {
    x0: c.ix * CELL - HALF,
    z0: c.iz * CELL - HALF,
    x1: (c.ix + c.w) * CELL - HALF,
    z1: (c.iz + c.d) * CELL - HALF,
  };
}

export function generateLayout(seed: number): Layout {
  const rng = Rng.forStage(seed, 'layout');
  const s = (v: number) => rng.snap(v, CELL);

  // --- open spine ---------------------------------------------------------------------------
  const cw = s(rng.range(11.4, 14.4));
  const cd = s(rng.range(10.8, 13.2));
  const cx0 = s(rng.range(-5.4, -1.8));
  const cx1 = cx0 + cw;
  const cz0 = s(rng.range(-12, -9.6));
  const cz1 = cz0 + cd;
  const courtRect: Rect = { x0: cx0, z0: cz0, x1: cx1, z1: cz1 };

  const md = s(rng.range(7.8, 9.6));
  const mw = s(rng.range(7.2, 9.0));
  const mx0 = s(cx0 + rng.range(1.2, cw - mw - 0.6));
  const market: Rect = { x0: mx0, z0: cz1, x1: mx0 + mw, z1: cz1 + md };

  const aw = rng.chance(0.5) ? 3.0 : 3.6;
  const alleys: Rect[] = [];
  const ax0 = s(rng.range(market.x0, market.x1 - aw));
  if (rng.chance(0.6) && market.z1 < 12) {
    // Dogleg: the street end is offset by one bay or two.
    const jog = rng.pick([-2.4, -1.2, 1.2, 2.4]);
    const zj = s(rng.range(market.z1 + 3, 18));
    alleys.push({ x0: ax0, z0: market.z1, x1: ax0 + aw, z1: zj + aw });
    alleys.push({ x0: ax0 + jog, z0: zj, x1: ax0 + jog + aw, z1: HALF });
    const lo = Math.min(ax0, ax0 + jog);
    alleys.push({ x0: lo, z0: zj, x1: Math.max(ax0, ax0 + jog) + aw, z1: zj + aw });
  } else {
    alleys.push({ x0: ax0, z0: market.z1, x1: ax0 + aw, z1: HALF });
  }

  const ledge = 1.2;
  const pool: Rect = { x0: cx0 + 1.8, z0: cz0 + ledge, x1: cx1 - ledge, z1: cz1 - ledge };
  const courtyard = { rect: courtRect, pool, floorY: -0.9, waterY: -0.76, stepsSide: 'S' as const };

  // --- role towers ----------------------------------------------------------------------------
  const towers: Tower[] = [];
  const add = (role: TowerRole, rect: Rect, floors: number, dead: number): Tower => {
    const t: Tower = {
      id: towers.length,
      role,
      rect,
      floors,
      height: floors * FLOOR_H,
      tiers: [],
      cantilevers: [],
      dead,
      parapet: role === 'annex' ? 0.9 : 1.1,
    };
    towers.push(t);
    return t;
  };

  const bridgeFloor = rng.int(13, 15);
  // Stair tower: west of the courtyard, north face flush with the courtyard's north edge.
  const sW = s(rng.range(10.8, 13.2));
  const S = add(
    'stair',
    { x0: Math.max(-HALF, cx0 - sW), z0: cz0, x1: cx0, z1: Math.min(cz0 + s(rng.range(12.6, 15.6)), HALF - 4) },
    Math.min(26, bridgeFloor + rng.int(4, 9)),
    0,
  );
  // Rooftop tower: north of the stair tower, across a gap the bridge spans; touches the north edge.
  const gap = s(rng.range(3.6, 4.8));
  const R = add(
    'rooftop',
    { x0: Math.max(-HALF, S.rect.x0 + s(rng.range(-1.2, 1.2))), z0: -HALF, x1: S.rect.x1 + s(rng.range(0, 1.8)), z1: cz0 - gap },
    bridgeFloor,
    0.35,
  );
  // Collapsed tower: east of the courtyard, the sheared face looks into the courtyard.
  const cW = Math.min(s(rng.range(10.2, 12.6)), HALF - cx1);
  const C = add(
    'collapse',
    { x0: cx1, z0: Math.max(-HALF, cz0 - s(rng.range(0, 2.4))), x1: cx1 + cW, z1: cz1 + s(rng.range(-1.2, 1.2)) },
    rng.int(16, 23),
    0.85,
  );
  const bridgeGap: Rect = { x0: Math.max(S.rect.x0, R.rect.x0), z0: R.rect.z1, x1: Math.min(S.rect.x1, R.rect.x1), z1: S.rect.z0 };
  // Courtyard wall: a lived-in tower closes the courtyard's far (north) side, so the hero reflection always has
  // a lit facade across the water. A 1.2 m slot is left at the corner next to the collapsed tower.
  const nx0 = R.rect.x1 + s(rng.range(1.2, 2.4));
  const nx1 = cx1 - 1.2;
  if (nx1 - nx0 >= 4.8) add('filler', { x0: nx0, z0: -HALF, x1: nx1, z1: cz0 }, rng.int(10, 20), rng.range(0, 0.15));

  // --- filler packing -------------------------------------------------------------------------
  const grid = new Grid();
  grid.block(courtRect);
  grid.block(market, 0.6);
  for (const a of alleys) grid.block(a, 0.6);
  grid.block(bridgeGap);
  const gapOf = () => rng.pick([1.2, 1.2, 1.8, 1.8, 2.4, 3.0]);
  grid.block(S.rect, 1.2);
  grid.block(R.rect, gapOf());
  grid.block(C.rect, gapOf());
  for (const t of towers) if (t.role === 'filler') grid.block(t.rect, 1.2);
  let fillers = towers.filter((t) => t.role === 'filler').length;

  const MAX_SIDE = 15.6;
  for (let guard = 0; guard < 40 && fillers < 6; guard++) {
    const c = grid.largest(8); // >= 4.8 m
    if (!c) break;
    let r = cellsToRect(c);
    // Cut oversized lots, keeping the part against the footprint boundary or street.
    if (rectW(r) > MAX_SIDE) {
      const w = s(rng.range(8.4, 13.2));
      r = r.x0 <= -HALF + 0.01 || rng.chance(0.5) ? { ...r, x1: r.x0 + w } : { ...r, x0: r.x1 - w };
    }
    if (rectD(r) > MAX_SIDE) {
      const d = s(rng.range(8.4, 13.2));
      r = r.z1 >= HALF - 0.01 || rng.chance(0.5) ? { ...r, z0: r.z1 - d } : { ...r, z1: r.z0 + d };
    }
    const nearStreet = r.z1 > HALF - 6;
    const floors = nearStreet ? rng.int(6, 15) : rng.int(9, 24);
    add('filler', r, floors, rng.range(0, 0.4));
    grid.block(r, gapOf());
    fillers++;
  }
  // Annexes: low and mid-rise structures in the leftovers (extensions, sheds, walk-ups).
  for (let guard = 0; guard < 30; guard++) {
    const c = grid.largest(5); // >= 3 m
    if (!c) break;
    let r = cellsToRect(c);
    if (rectW(r) > 9.6) r = { ...r, x1: r.x0 + 9.6 };
    if (rectD(r) > 9.6) r = { ...r, z1: r.z0 + 9.6 };
    const big = rectW(r) * rectD(r) > 30;
    add('annex', r, big ? rng.int(2, 6) : rng.int(1, 3), 0);
    grid.block(r, 1.2);
  }
  growLots(towers, [courtRect, market, ...alleys, bridgeGap], rng);
  // The largest non-role filler away from the street becomes the tall tower (~80-90 m).
  let tall: Tower | null = null;
  for (const t of towers) {
    if (t.role !== 'filler' || t.rect.z1 > HALF - 6) continue;
    if (!tall || rectW(t.rect) * rectD(t.rect) > rectW(tall.rect) * rectD(tall.rect)) tall = t;
  }
  if (tall) {
    tall.role = 'tall';
    tall.floors = rng.int(26, 30);
    tall.height = tall.floors * FLOOR_H;
    tall.dead = 0.25;
  }

  const layout: Layout = {
    seed,
    mirrored: false,
    street: { x0: -HALF - 40, z0: HALF, x1: HALF + 40, z1: HALF + 10 },
    alleys,
    market,
    courtyard,
    towers,
    stairId: S.id,
    collapseId: C.id,
    rooftopId: R.id,
    bridgeGap,
  };
  if (rng.chance(0.5)) mirrorLayout(layout);
  return layout;
}

/**
 * Grow filler and annex lots side by side until each side reaches its target gap (1.2-3 m) to the nearest
 * neighbour, the footprint edge, or open space. Makes the block as packed as PLAN §3.1 asks.
 */
function growLots(towers: Tower[], open: Rect[], rng: Rng): void {
  const STEP = 0.6;
  const gaps = new Map<number, number[]>();
  for (const t of towers) gaps.set(t.id, [0, 1, 2, 3].map(() => rng.pick([1.2, 1.2, 1.2, 1.8, 1.8, 2.4, 3.0])));
  const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 - 1e-6 && a.x1 > b.x0 + 1e-6 && a.z0 < b.z1 - 1e-6 && a.z1 > b.z0 + 1e-6;
  for (let iter = 0; iter < 30; iter++) {
    let grew = false;
    for (const t of towers) {
      if (t.role !== 'filler' && t.role !== 'annex' && t.role !== 'tall') continue;
      const maxSide = t.role === 'annex' ? 10.2 : 16.2;
      const g = gaps.get(t.id)!;
      for (let side = 0; side < 4; side++) {
        const r = { ...t.rect };
        if (side === 0) r.x0 -= STEP;
        if (side === 1) r.x1 += STEP;
        if (side === 2) r.z0 -= STEP;
        if (side === 3) r.z1 += STEP;
        if (r.x0 < -HALF || r.x1 > HALF || r.z0 < -HALF || r.z1 > HALF) continue;
        if (rectW(r) > maxSide || rectD(r) > maxSide) continue;
        // The probe is the newly added strip, inflated by this side's target gap.
        const probe: Rect =
          side === 0 ? { x0: r.x0 - g[0], z0: r.z0, x1: t.rect.x0, z1: r.z1 }
          : side === 1 ? { x0: t.rect.x1, z0: r.z0, x1: r.x1 + g[1], z1: r.z1 }
          : side === 2 ? { x0: r.x0, z0: r.z0 - g[2], x1: r.x1, z1: t.rect.z0 }
          : { x0: r.x0, z0: t.rect.z1, x1: r.x1, z1: r.z1 + g[3] };
        const strip: Rect =
          side === 0 ? { x0: r.x0, z0: r.z0, x1: t.rect.x0, z1: r.z1 }
          : side === 1 ? { x0: t.rect.x1, z0: r.z0, x1: r.x1, z1: r.z1 }
          : side === 2 ? { x0: r.x0, z0: r.z0, x1: r.x1, z1: t.rect.z0 }
          : { x0: r.x0, z0: t.rect.z1, x1: r.x1, z1: r.z1 };
        if (open.some((o) => overlaps(strip, o))) continue;
        if (towers.some((o) => o !== t && overlaps(probe, { x0: o.rect.x0, z0: o.rect.z0, x1: o.rect.x1, z1: o.rect.z1 }))) continue;
        t.rect = r;
        grew = true;
      }
    }
    if (!grew) break;
  }
}

function mirrorRect(r: Rect): Rect {
  return { x0: -r.x1, z0: r.z0, x1: -r.x0, z1: r.z1 };
}

function mirrorLayout(l: Layout): void {
  l.mirrored = true;
  l.street = mirrorRect(l.street);
  l.alleys = l.alleys.map(mirrorRect);
  l.market = mirrorRect(l.market);
  l.courtyard.rect = mirrorRect(l.courtyard.rect);
  l.courtyard.pool = mirrorRect(l.courtyard.pool);
  l.bridgeGap = mirrorRect(l.bridgeGap);
  for (const t of l.towers) t.rect = mirrorRect(t.rect);
}

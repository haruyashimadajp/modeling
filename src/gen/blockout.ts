// Phase 1 blockout geometry: emits everything layout/massing/circulation describe as grey-box geometry
// (merged chunks + collider soup + light list). Later phases replace the flat walls with the facade
// generator (Phase 3), sign blanks with SDF neon (Phase 4), and enrich the collapse (Phase 6).

import { Rng, hash3f } from './rng';
import { dsin, dcos, dhypot } from './dmath';
import type { MeshBuilder, ColliderBuilder, V3 } from './builder';
import type { Circulation, Dir, HeroLight, Layout, Light, Rect, Tower, Walkway } from './types';
import { BAY, FLOOR_H, HALF, MAT, opposite, rectW, rectD } from './types';
import { dress, type DressStats } from './dressing';
import { emitFace, facePoint, layoutFace, planTower, shopLights, type FacadeContext, type FacadeFace, type Reservation, type TowerPlan } from './facade';
import { CORE, coreFrame } from './circulation';
import { openFaces, cantileverDepth, type OpenFace } from './massing';

export interface BlockoutOut {
  lights: Light[];
  heroLights: HeroLight[];
  water: number[];
  facades: FacadeFace[];
  facadeStats: { windows: number; geomWindows: number; tris: number };
  dressStats: DressStats;
}

type Opening = { u0: number; u1: number; y0: number; y1: number };
type SignSpec = { f: OpenFace; a: number; y0: number; blade: boolean; h: number; wdt: number; lit: boolean; ci: number };

const NEON: [number, [number, number, number]][] = [
  [MAT.EMISSIVE_CYAN, [0.2, 0.9, 1.0]],
  [MAT.EMISSIVE_MAGENTA, [1.0, 0.2, 0.62]],
  [MAT.EMISSIVE_AMBER, [1.0, 0.62, 0.15]],
  [MAT.EMISSIVE_WARM, [1.0, 0.8, 0.6]],
];

const WALL_SEG = { segU: BAY, segV: FLOOR_H };

/** Subtract b from a; returns up to 4 non-overlapping rects. */
export function subtractRect(a: Rect, b: Rect): Rect[] {
  if (b.x0 >= a.x1 || b.x1 <= a.x0 || b.z0 >= a.z1 || b.z1 <= a.z0) return [a];
  const out: Rect[] = [];
  if (b.z0 > a.z0) out.push({ x0: a.x0, z0: a.z0, x1: a.x1, z1: b.z0 });
  if (b.z1 < a.z1) out.push({ x0: a.x0, z0: b.z1, x1: a.x1, z1: a.z1 });
  const z0 = Math.max(a.z0, b.z0);
  const z1 = Math.min(a.z1, b.z1);
  if (b.x0 > a.x0) out.push({ x0: a.x0, z0, x1: b.x0, z1 });
  if (b.x1 < a.x1) out.push({ x0: b.x1, z0, x1: a.x1, z1 });
  return out.filter((r) => rectW(r) > 1e-3 && rectD(r) > 1e-3);
}

/** Interval [a0,a1] minus a list of intervals. */
function subtractIntervals(a0: number, a1: number, cuts: [number, number][]): [number, number][] {
  let parts: [number, number][] = [[a0, a1]];
  for (const [c0, c1] of cuts) {
    const next: [number, number][] = [];
    for (const [p0, p1] of parts) {
      if (c1 <= p0 || c0 >= p1) {
        next.push([p0, p1]);
        continue;
      }
      if (c0 > p0) next.push([p0, c0]);
      if (c1 < p1) next.push([c1, p1]);
    }
    parts = next;
  }
  return parts.filter(([p0, p1]) => p1 - p0 > 1e-3);
}

export function buildBlockout(layout: Layout, circ: Circulation, mb: MeshBuilder, cb: ColliderBuilder): BlockoutOut {
  const rng = Rng.forStage(layout.seed, 'blockout');
  const lights: Light[] = [];
  const water: number[] = [];
  const S = layout.towers[layout.stairId];
  const R = layout.towers[layout.rooftopId];
  const C = layout.towers[layout.collapseId];
  const core = circ.core;
  const fr = coreFrame(core);
  const coreTop = S.height + FLOOR_H;

  const solid = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: number, skip?: string[], seg = WALL_SEG) => {
    mb.box(x0, y0, z0, x1, y1, z1, mat, { ...seg, skip });
    cb.box(x0, y0, z0, x1, y1, z1);
  };

  /** Wall box (axis-aligned) with rectangular openings. along = 'z' means the wall runs along z. */
  const wall = (
    x0: number, z0: number, x1: number, z1: number, y0: number, y1: number,
    along: 'x' | 'z', openings: Opening[], mat: number,
  ) => {
    const a0 = along === 'z' ? z0 : x0;
    const a1 = along === 'z' ? z1 : x1;
    const brk = new Set<number>([a0, a1]);
    for (const o of openings) {
      brk.add(Math.min(a1, Math.max(a0, o.u0)));
      brk.add(Math.min(a1, Math.max(a0, o.u1)));
    }
    const bs = [...brk].sort((p, q) => p - q);
    for (let i = 0; i + 1 < bs.length; i++) {
      const s0 = bs[i];
      const s1 = bs[i + 1];
      if (s1 - s0 < 1e-3) continue;
      const mid = (s0 + s1) / 2;
      const cuts = openings.filter((o) => o.u0 <= mid && o.u1 >= mid).map((o) => [o.y0, o.y1] as [number, number]);
      for (const [p0, p1] of subtractIntervals(y0, y1, cuts)) {
        if (along === 'z') solid(x0, p0, s0, x1, p1, s1, mat);
        else solid(s0, p0, z0, s1, p1, z1, mat);
      }
    }
  };

  // ---------------------------------------------------------------------------------------------
  // Ground
  const pool = layout.courtyard.pool;
  const court = layout.courtyard;
  const isOpenPaved = (x: number, z: number) =>
    (x >= layout.market.x0 && x <= layout.market.x1 && z >= layout.market.z0 && z <= layout.market.z1) ||
    (x >= court.rect.x0 && x <= court.rect.x1 && z >= court.rect.z0 && z <= court.rect.z1);
  const insideTower = (x: number, z: number) =>
    layout.towers.some((t) => x > t.rect.x0 + 0.05 && x < t.rect.x1 - 0.05 && z > t.rect.z0 + 0.05 && z < t.rect.z1 - 0.05);
  const groundRects = subtractRect({ x0: -HALF, z0: -HALF, x1: HALF, z1: HALF }, pool);
  for (const g of groundRects) {
    const nx = Math.max(1, Math.round(rectW(g) / BAY));
    const nz = Math.max(1, Math.round(rectD(g) / BAY));
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x0 = g.x0 + (rectW(g) * i) / nx;
        const x1 = g.x0 + (rectW(g) * (i + 1)) / nx;
        const z0 = g.z0 + (rectD(g) * j) / nz;
        const z1 = g.z0 + (rectD(g) * (j + 1)) / nz;
        const cx = (x0 + x1) / 2;
        const cz = (z0 + z1) / 2;
        if (insideTower(cx, cz)) continue;
        mb.rawQuad([x0, 0, z1], [x1, 0, z1], [x1, 0, z0], [x0, 0, z0], [0, 1, 0], isOpenPaved(cx, cz) ? MAT.PAVING : MAT.ASPHALT);
      }
    }
    cb.quad([g.x0, 0, g.z1], [g.x1, 0, g.z1], [g.x1, 0, g.z0], [g.x0, 0, g.z0]);
  }
  // Street (south), sidewalks with curbs, and the outer ground out into the fog.
  const st = layout.street;
  const curbH = 0.12;
  for (let x = st.x0; x < st.x1 - 1e-3; x += 2.4) {
    // near sidewalk z in [HALF, HALF+2.4], road, far sidewalk.
    mb.box(x, 0, HALF, x + 2.4, curbH, HALF + 2.4, MAT.PAVING, { skip: ['ny', 'nz', 'px', 'nx'], segU: 1.2 });
    mb.box(x, 0, st.z1 - 2.4, x + 2.4, curbH, st.z1, MAT.PAVING, { skip: ['ny', 'pz', 'px', 'nx'], segU: 1.2 });
    for (let z = HALF + 2.4; z < st.z1 - 2.4 - 1e-3; z += 1.2)
      mb.rawQuad([x, 0, z + 1.2], [x + 2.4, 0, z + 1.2], [x + 2.4, 0, z], [x, 0, z], [0, 1, 0], MAT.ASPHALT);
  }
  cb.box(st.x0, 0, HALF, st.x1, curbH, HALF + 2.4);
  cb.box(st.x0, 0, st.z1 - 2.4, st.x1, curbH, st.z1);
  cb.quad([st.x0, 0, st.z1], [st.x1, 0, st.z1], [st.x1, 0, st.z0], [st.x0, 0, st.z0]);
  const OUT = 160;
  const outer: Rect[] = [
    { x0: -OUT, z0: -OUT, x1: OUT, z1: -HALF },
    { x0: -OUT, z0: -HALF, x1: -HALF, z1: HALF },
    { x0: HALF, z0: -HALF, x1: OUT, z1: HALF },
    { x0: -OUT, z0: HALF, x1: st.x0, z1: st.z1 },
    { x0: st.x1, z0: HALF, x1: OUT, z1: st.z1 },
    { x0: -OUT, z0: st.z1, x1: OUT, z1: OUT },
  ];
  for (const o of outer) {
    mb.face([(o.x0 + o.x1) / 2, 0, (o.z0 + o.z1) / 2], [1, 0, 0], [0, 0, -1], rectW(o) / 2, rectD(o) / 2, [0, 1, 0], MAT.ASPHALT, { segU: 8, segV: 8, alive: 0.6 });
    cb.quad([o.x0, 0, o.z1], [o.x1, 0, o.z1], [o.x1, 0, o.z0], [o.x0, 0, o.z0]);
  }
  // Invisible boundary so the player stays in the block and on the near side of the street.
  const B = HALF + 3;
  cb.invisible(() => {
    cb.box(-B - 1, -1, -B - 1, B + 1, 6, -B);
    cb.box(-B - 1, -1, -B, -B, 6, st.z1 - 1.5);
    cb.box(B, -1, -B, B + 1, 6, st.z1 - 1.5);
    cb.box(-B - 1, -1, st.z1 - 1.5, B + 1, 6, st.z1 - 0.5);
  });

  // ---------------------------------------------------------------------------------------------
  // Sunken flooded courtyard
  const fy = court.floorY;
  mb.face([(pool.x0 + pool.x1) / 2, fy, (pool.z0 + pool.z1) / 2], [1, 0, 0], [0, 0, -1], rectW(pool) / 2, rectD(pool) / 2, [0, 1, 0], MAT.TILE, { segU: BAY, segV: BAY });
  cb.quad([pool.x0, fy, pool.z1], [pool.x1, fy, pool.z1], [pool.x1, fy, pool.z0], [pool.x0, fy, pool.z0]);
  // Pool walls (faces looking into the pool).
  mb.face([(pool.x0 + pool.x1) / 2, fy / 2, pool.z0], [1, 0, 0], [0, 1, 0], rectW(pool) / 2, -fy / 2, [0, 0, 1], MAT.TILE, { segU: BAY });
  mb.face([(pool.x0 + pool.x1) / 2, fy / 2, pool.z1], [-1, 0, 0], [0, 1, 0], rectW(pool) / 2, -fy / 2, [0, 0, -1], MAT.TILE, { segU: BAY });
  mb.face([pool.x0, fy / 2, (pool.z0 + pool.z1) / 2], [0, 0, -1], [0, 1, 0], rectD(pool) / 2, -fy / 2, [1, 0, 0], MAT.TILE, { segU: BAY });
  mb.face([pool.x1, fy / 2, (pool.z0 + pool.z1) / 2], [0, 0, 1], [0, 1, 0], rectD(pool) / 2, -fy / 2, [-1, 0, 0], MAT.TILE, { segU: BAY });
  cb.quad([pool.x0, fy, pool.z0], [pool.x1, fy, pool.z0], [pool.x1, 0, pool.z0], [pool.x0, 0, pool.z0]);
  cb.quad([pool.x1, fy, pool.z1], [pool.x0, fy, pool.z1], [pool.x0, 0, pool.z1], [pool.x1, 0, pool.z1]);
  cb.quad([pool.x0, fy, pool.z1], [pool.x0, fy, pool.z0], [pool.x0, 0, pool.z0], [pool.x0, 0, pool.z1]);
  cb.quad([pool.x1, fy, pool.z0], [pool.x1, fy, pool.z1], [pool.x1, 0, pool.z1], [pool.x1, 0, pool.z0]);
  // Steps down from the market side.
  const mcx = (layout.market.x0 + layout.market.x1) / 2;
  const stepW = 3.6;
  const sx0 = Math.max(pool.x0, Math.min(pool.x1 - stepW, mcx - stepW / 2));
  const nSteps = 6;
  const rise = -fy / nSteps;
  for (let i = 0; i < nSteps - 1; i++) {
    const top = -rise * (i + 1);
    mb.box(sx0, fy, pool.z1 - 0.3 * (i + 1), sx0 + stepW, top, pool.z1 - 0.3 * i, MAT.CONCRETE_DARK, { skip: ['ny'], segU: 1.2 });
  }
  cb.beam([sx0 + stepW / 2, -0.05, pool.z1 + 0.15], [sx0 + stepW / 2, fy - 0.05, pool.z1 - 0.3 * nSteps + 0.15], stepW, 0.1);
  water.push(pool.x0, pool.z0, pool.x1, pool.z1, court.waterY);

  // Ground height including the rubble cone (set by buildCollapse); used to seat things on the rubble.
  let groundAt = (x: number, z: number) => (x > pool.x0 && x < pool.x1 && z > pool.z0 && z < pool.z1 ? fy : 0);

  // ---------------------------------------------------------------------------------------------
  // Towers. Facade layout (D7): sign reservations are planned first (composition-critical, Phase 1 placement), so
  // the facade generator never puts a window under a sign; then every tower wall is laid out as a cell grid.
  const signPlan = planSigns();
  const coveredBy = (t: Tower, d: Dir, plane: number, a: number, y: number): boolean => {
    const p = facePoint(d, plane, a, y, 0.3);
    if (t === S && p[0] > core.rect.x0 && p[0] < core.rect.x1 && p[2] > core.rect.z0 && p[2] < core.rect.z1) return true;
    for (const o of layout.towers) {
      if (o === t) continue;
      const tier = o.tiers.find((ti) => y >= ti.y0 && y < ti.y1);
      const r = tier ? tier.rect : null;
      if (r && p[0] > r.x0 && p[0] < r.x1 && p[2] > r.z0 && p[2] < r.z1) return true;
    }
    return false;
  };
  const fctx: FacadeContext = { layout, circ, aliveAt: mb.aliveAt, signs: signPlan.res, covered: coveredBy };
  const facadeFaces: FacadeFace[] = [];
  const facStats = { windows: 0, geomWindows: 0, tris: 0 };
  const openList = openFaces(layout);
  const openAt = (t: Tower, d: Dir, plane: number, a: number): boolean =>
    openList.some((f) => f.tower === t && f.face === d && Math.abs(f.plane - plane) < 0.6 && a > f.a0 - 0.3 && a < f.a1 + 0.3) ||
    (d === 'S' && Math.abs(plane - HALF) < 1.3);
  for (const t of layout.towers) {
    if (t === C) continue;
    buildTowerShell(t, t === S ? core.rect : null);
  }
  buildCollapse(C);

  /** A facade box: four laid-out walls (one skipped against the tower for cantilevers), roof, collider. */
  function facadeBox(t: Tower, plan: TowerPlan, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, rows: number[], cantilever: Dir | null): void {
    const walls: [Dir, number, number, number][] = [['E', x1, z0, z1], ['W', x0, z0, z1], ['S', z1, x0, x1], ['N', z0, x0, x1]];
    for (const [d, plane, a0, a1] of walls) {
      if (cantilever && d === opposite(cantilever)) continue;
      const f = layoutFace(fctx, t, plan, d, plane, a0, a1, y0, y1, rows, (a) => openAt(t, d, plane, a), cantilever !== null);
      const t0 = mb.triCount();
      const st = emitFace(mb, fctx, f, (c) => (c.band === 'ext' ? plan.extMat : plan.mat));
      facStats.tris += mb.triCount() - t0;
      facStats.windows += st.windows;
      facStats.geomWindows += st.geomWindows;
      facadeFaces.push(f);
    }
    mb.face([(x0 + x1) / 2, y1, (z0 + z1) / 2], [1, 0, 0], [0, 0, -1], (x1 - x0) / 2, (z1 - z0) / 2, [0, 1, 0], MAT.ROOF, { segU: BAY, segV: BAY });
    cb.box(x0, y0, z0, x1, y1, z1);
  }

  function buildTowerShell(t: Tower, exclude: Rect | null): void {
    const plan = planTower(layout, t);
    for (let ti = 0; ti < t.tiers.length; ti++) {
      const tier = t.tiers[ti];
      const pieces = exclude ? subtractRect(tier.rect, exclude) : [tier.rect];
      for (const p of pieces) facadeBox(t, plan, p.x0, tier.y0, p.z0, p.x1, tier.y1, p.z1, plan.rows, null);
      // Floor bands (slab edges) at every storey line, skipping where the stair core sits. The line where an
      // extension starts is a heavier, deeper band (the old roof slab).
      for (const y of plan.rows) {
        if (y < tier.y0 + 0.5 || y > tier.y1 - 0.5) continue;
        const ext = plan.extY !== null && Math.abs(y - plan.extY) < 1e-3;
        edgeBoxes(tier.rect, y - (ext ? 0.42 : 0.27), y - 0.02, ext ? 0.2 : 0.1, 0, MAT.SLAB, exclude, false);
      }
      // Parapet / terrace edge.
      const top = tier.y1;
      const cuts: Rect[] = [];
      if (exclude) cuts.push(exclude);
      if (t === R) {
        const b = circ.walkways.find((w) => w.kind === 'bridge' && w.route)!;
        cuts.push({ x0: b.rect.x0, z0: R.rect.z1 - 1, x1: b.rect.x1, z1: R.rect.z1 + 1 });
      }
      edgeBoxes(tier.rect, top, top + t.parapet, -0.25, 0, MAT.CONCRETE_DARK, null, true, cuts);
    }
    // Cantilevered volumes over the open space (massing stage decided where).
    for (const c of t.cantilevers) {
      const r = t.rect;
      let x0: number, x1: number, z0: number, z1: number;
      if (c.face === 'E') [x0, x1, z0, z1] = [r.x1, r.x1 + c.depth, c.a0, c.a1];
      else if (c.face === 'W') [x0, x1, z0, z1] = [r.x0 - c.depth, r.x0, c.a0, c.a1];
      else if (c.face === 'S') [x0, x1, z0, z1] = [c.a0, c.a1, r.z1, r.z1 + c.depth];
      else [x0, x1, z0, z1] = [c.a0, c.a1, r.z0 - c.depth, r.z0];
      const rows: number[] = [];
      for (let y = c.y0; y <= c.y1 + 1e-3; y += FLOOR_H) rows.push(y);
      facadeBox(t, plan, x0, c.y0, z0, x1, c.y1, z1, rows, c.face);
      // slab lip under and on top of the box
      mb.box(x0 - 0.06, c.y0 - 0.18, z0 - 0.06, x1 + 0.06, c.y0, z1 + 0.06, MAT.SLAB, { segU: BAY });
      mb.box(x0 - 0.04, c.y1, z0 - 0.04, x1 + 0.04, c.y1 + 0.5, z1 + 0.04, MAT.CONCRETE_DARK, { segU: BAY, skip: ['ny'] });
    }
    roofStuff(t);
  }

  /** Boxes along the outline of r. out > 0 protrudes outward; out < 0 sits inside the outline (parapets). */
  function edgeBoxes(r: Rect, y0: number, y1: number, out: number, _unused: number, mat: number, exclude: Rect | null, collide: boolean, cuts: Rect[] = []): void {
    const t = Math.abs(out);
    const all = exclude ? [exclude, ...cuts] : cuts;
    const emit = (x0: number, z0: number, x1: number, z1: number) => {
      mb.box(x0, y0, z0, x1, y1, z1, mat, { segU: BAY, skip: out > 0 ? [] : ['ny'] });
      // Parapet colliders extend to 2.6 m (invisible) so jumping - even chained off roof boxes - can't clear them.
      if (collide) {
        cb.box(x0, y0, z0, x1, y1, z1);
        if (out < 0 && y1 < y0 + 2.6) cb.invisible(() => cb.box(x0, y1, z0, x1, y0 + 2.6, z1));
      }
    };
    const xCuts = (zLine: number) => all.filter((c) => zLine >= c.z0 - 0.3 && zLine <= c.z1 + 0.3).map((c) => [c.x0, c.x1] as [number, number]);
    const zCuts = (xLine: number) => all.filter((c) => xLine >= c.x0 - 0.3 && xLine <= c.x1 + 0.3).map((c) => [c.z0, c.z1] as [number, number]);
    if (out > 0) {
      for (const [a, b] of subtractIntervals(r.x0 - t, r.x1 + t, xCuts(r.z0))) emit(a, r.z0 - t, b, r.z0);
      for (const [a, b] of subtractIntervals(r.x0 - t, r.x1 + t, xCuts(r.z1))) emit(a, r.z1, b, r.z1 + t);
      for (const [a, b] of subtractIntervals(r.z0, r.z1, zCuts(r.x0))) emit(r.x0 - t, a, r.x0, b);
      for (const [a, b] of subtractIntervals(r.z0, r.z1, zCuts(r.x1))) emit(r.x1, a, r.x1 + t, b);
    } else {
      for (const [a, b] of subtractIntervals(r.x0, r.x1, xCuts(r.z0))) emit(a, r.z0, b, r.z0 + t);
      for (const [a, b] of subtractIntervals(r.x0, r.x1, xCuts(r.z1))) emit(a, r.z1 - t, b, r.z1);
      for (const [a, b] of subtractIntervals(r.z0 + t, r.z1 - t, zCuts(r.x0))) emit(r.x0, a, r.x0 + t, b);
      for (const [a, b] of subtractIntervals(r.z0 + t, r.z1 - t, zCuts(r.x1))) emit(r.x1 - t, a, r.x1, b);
    }
  }

  function prism(cx: number, cz: number, r: number, y0: number, y1: number, n: number, mat: number, cap = true): void {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      const p0: V3 = [cx + dcos(a0) * r, y0, cz + dsin(a0) * r];
      const p1: V3 = [cx + dcos(a1) * r, y0, cz + dsin(a1) * r];
      const am = (a0 + a1) / 2;
      const nrm: V3 = [dcos(am), 0, dsin(am)];
      mb.rawQuad(p1, p0, [p0[0], y1, p0[2]], [p1[0], y1, p1[2]], nrm, mat);
      if (cap) mb.rawQuad([cx, y1, cz], [cx, y1, cz], [p1[0], y1, p1[2]], [p0[0], y1, p0[2]], [0, 1, 0], mat);
    }
    cb.box(cx - r * 0.9, y0, cz - r * 0.9, cx + r * 0.9, y1, cz + r * 0.9);
  }

  function roofStuff(t: Tower): void {
    const top = t.tiers[t.tiers.length - 1];
    const r = top.rect;
    const y = top.y1;
    if (t.role === 'annex') return;
    const tr = new Rng(layout.seed, 1000 + t.id);
    const busy = (x: number, z: number, m: number) =>
      (exclude(t) && x > core.rect.x0 - m && x < core.rect.x1 + m && z > core.rect.z0 - m && z < core.rect.z1 + m) ||
      (t === R && Math.abs(x - (fr.bridgeX[0] + fr.bridgeX[1]) / 2) < 2.2 + m && z > R.rect.z1 - 5 - m) ||
      nearRoute(x, y, z, m + 1.0);
    // Stair hut (except on the stair tower, whose core rises above the roof).
    if (t !== S && rectW(r) > 6 && rectD(r) > 6) {
      const hx = tr.chance(0.5) ? r.x0 + 0.6 : r.x1 - 3.4;
      const hz = tr.chance(0.5) ? r.z0 + 0.6 : r.z1 - 3.0;
      if (!busy(hx + 1.4, hz + 1.2, 1.5)) solid(hx, y, hz, hx + 2.8, y + 2.6, hz + 2.4, MAT.CONCRETE_DARK, ['ny']);
    }
    // Water tanks on stilts.
    const tanks = tr.int(0, rectW(r) * rectD(r) > 90 ? 2 : 1);
    for (let i = 0; i < tanks; i++) {
      const cx = tr.range(r.x0 + 1.8, r.x1 - 1.8);
      const cz = tr.range(r.z0 + 1.8, r.z1 - 1.8);
      if (busy(cx, cz, 1.6)) continue;
      const rad = tr.range(0.9, 1.4);
      const legs = 1.6;
      for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        mb.beam([cx + dx * rad * 0.7, y, cz + dz * rad * 0.7], [cx + dx * rad * 0.7, y + legs, cz + dz * rad * 0.7], 0.12, 0.12, MAT.RUST);
      }
      mb.box(cx - rad, y + legs - 0.1, cz - rad, cx + rad, y + legs, cz + rad, MAT.RUST);
      // One collapsed tank on dead roofs: tilted.
      if (t.dead > 0.3 && tr.chance(0.35)) {
        mb.obox([cx, y + rad * 0.8, cz], [0.94, 0.34, 0], [-0.34, 0.94, 0], [0, 0, 1], rad, rad * 0.8, rad, MAT.RUST);
      } else prism(cx, cz, rad, y + legs, y + legs + tr.range(1.6, 2.4), 10, MAT.RUST);
    }
    // Antenna forest (denser on dead roofs).
    const ants = Math.round(tr.range(2, 5) + t.dead * 10);
    for (let i = 0; i < ants; i++) {
      const ax = tr.range(r.x0 + 0.5, r.x1 - 0.5);
      const az = tr.range(r.z0 + 0.5, r.z1 - 0.5);
      if (busy(ax, az, 0.5)) continue;
      const h = tr.range(2.5, 9);
      const bend = t.dead > 0.3 && tr.chance(0.4);
      const mid: V3 = [ax, y + h * 0.6, az];
      const tip: V3 = bend ? [ax + tr.range(-1.5, 1.5), y + h * 0.75, az + tr.range(-1.5, 1.5)] : [ax, y + h, az];
      mb.beam([ax, y, az], mid, 0.07, 0.07, MAT.METAL);
      mb.beam(mid, tip, 0.05, 0.05, MAT.METAL);
      if (tr.chance(0.5)) mb.beam([ax - 0.6, y + h * 0.5, az], [ax + 0.6, y + h * 0.5, az], 0.04, 0.04, MAT.METAL);
      if (tr.chance(0.3)) mb.beam([ax, y + h * 0.4, az - 0.5], [ax, y + h * 0.4, az + 0.5], 0.04, 0.04, MAT.METAL);
    }
    // Squatter shacks: corrugated lean-tos built on dead roofs.
    const shacks = t === R ? 0 : tr.int(0, t.dead > 0.2 ? 2 : 1);
    for (let i = 0; i < shacks; i++) {
      const w = tr.range(1.8, 3.0);
      const d = tr.range(1.6, 2.4);
      const sx = tr.chance(0.5) ? r.x0 + 0.3 : r.x1 - 0.3 - w;
      const sz = tr.range(r.z0 + 0.3, r.z1 - 0.3 - d);
      if (busy(sx + w / 2, sz + d / 2, 1.2)) continue;
      shack(sx, y, sz, w, d, tr);
    }
    if (t === R) rooftopSet(tr);
    // AC / plant boxes.
    const boxes = tr.int(1, 4);
    for (let i = 0; i < boxes; i++) {
      const bx = tr.range(r.x0 + 1, r.x1 - 2);
      const bz = tr.range(r.z0 + 1, r.z1 - 2);
      if (busy(bx + 0.5, bz + 0.5, 1)) continue;
      solid(bx, y, bz, bx + tr.range(0.8, 1.6), y + tr.range(0.6, 1.2), bz + tr.range(0.6, 1.2), MAT.METAL, ['ny'], { segU: 9, segV: 9 });
    }
  }

  /** Is (x, z) within d of a route segment at about height y? Keeps clutter off the guaranteed path. */
  function nearRoute(x: number, y: number, z: number, d: number): boolean {
    const rt = circ.route;
    for (let i = 0; i + 1 < rt.length; i++) {
      const a = rt[i];
      const b = rt[i + 1];
      if (Math.abs(a.y - y) > 1.5 && Math.abs(b.y - y) > 1.5) continue;
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const l2 = vx * vx + vz * vz;
      const tt = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / l2)) : 0;
      if (dhypot(a.x + vx * tt - x, a.z + vz * tt - z) < d) return true;
    }
    return false;
  }

  function shack(x: number, y: number, z: number, w: number, d: number, tr: Rng): V3 {
    const h0 = tr.range(2.0, 2.3);
    const h1 = h0 + tr.range(0.25, 0.5);
    solid(x, y, z, x + w, y + h0, z + d, MAT.CORRUGATED, ['ny'], { segU: 9, segV: 9 });
    // sloped roof sheet overhanging
    mb.beam([x - 0.2, y + h1, z + d / 2], [x + w + 0.2, y + h0 + 0.05, z + d / 2], d + 0.4, 0.04, MAT.RUST);
    // door slab
    mb.box(x + w * 0.3, y, z - 0.02, x + w * 0.3 + 0.8, y + 1.9, z, MAT.METAL, { skip: ['pz'] });
    // Bare bulb on a bracket: someone lives here (and the roof deck around it reads at night).
    // On the back (+z) wall: the rooftop viewpoint looks at the shack from that side.
    const bx = x + w * 0.6;
    const bz = z + d;
    mb.beam([bx, y + 1.95, bz], [bx, y + 1.95, bz + 0.35], 0.02, 0.02, MAT.METAL);
    mb.box(bx - 0.05, y + 1.8, bz + 0.3, bx + 0.05, y + 1.92, bz + 0.4, MAT.EMISSIVE_WARM);
    lights.push({ pos: { x: bx, y: y + 1.75, z: bz + 0.45 }, color: [1.0, 0.68, 0.4], intensity: 5, distance: 10, priority: 3, kind: 'tungsten' });
    // A short mast on the wall (festoon anchor, see rooftopSet): keeps the bulb string above head height.
    mb.beam([bx + 0.25, y + h0 - 0.3, bz + 0.03], [bx + 0.25, y + 3.2, bz + 0.03], 0.035, 0.035, MAT.METAL);
    return [bx + 0.25, y + 3.2, bz + 0.03];
  }

  /** The rooftop landmark: dressing placed in the view cone from the bridge landing (3-12 m). */
  function rooftopSet(tr: Rng): void {
    const r = R.rect;
    const y = R.height;
    const vp = { x: (fr.bridgeX[0] + fr.bridgeX[1]) / 2, z: r.z1 - 1.6 };
    const sgn = core.doorFace === 'E' ? 1 : -1;
    const fx = sgn > 0 ? r.x0 + 0.5 : r.x1 - 0.5;
    let dx = fx - vp.x;
    let dz = r.z0 - 8 - vp.z;
    const dl = dhypot(dx, dz);
    dx /= dl;
    dz /= dl;
    const at = (dist: number, lat: number): [number, number] => [vp.x + dx * dist - dz * lat, vp.z + dz * dist + dx * lat];
    const inRoof = (x: number, z: number, m: number) => x > r.x0 + m && x < r.x1 - m && z > r.z0 + m && z < r.z1 - m;
    const place = (dist: number, lat: number, m: number): [number, number] | null => {
      for (const l of [lat, -lat, lat * 1.4, -lat * 1.4]) {
        const [x, z] = at(dist, l);
        if (inRoof(x, z, m) && !nearRoute(x, y, z, m + 0.5)) return [x, z];
      }
      return null;
    };
    // Collapsed water tank on buckled stilts.
    const tank = place(tr.range(5, 7), 2.6, 1.3);
    if (tank) {
      const [cx, cz] = tank;
      const rad = 1.1;
      mb.beam([cx - 0.8, y, cz - 0.8], [cx - 0.6, y + 1.5, cz - 0.7], 0.12, 0.12, MAT.RUST);
      mb.beam([cx + 0.8, y, cz - 0.8], [cx + 0.3, y + 0.7, cz - 0.4], 0.12, 0.12, MAT.RUST);
      mb.beam([cx - 0.8, y, cz + 0.8], [cx - 0.7, y + 1.4, cz + 0.7], 0.12, 0.12, MAT.RUST);
      // The tank itself: a riveted cylinder (r 0.95 m, 2 m tall) toppled 30 degrees onto its buckled stand, with two
      // hoop bands and a hatch on the raised end. (A tilted box read as a tent.) Same footprint as before: x cx+0.2
      // +- 1.32, z cz +- 0.95, up to 2.44 m (the festoon clearance test below relies on it).
      const tc: V3 = [cx + 0.2, y + 1.1, cz];
      const td: V3 = [0.5, 0.866, 0];
      const along = (t: number): V3 => [tc[0] + td[0] * t, tc[1] + td[1] * t, tc[2] + td[2] * t];
      mb.cyl(along(-1), along(1), 0.95, 16, MAT.RUST);
      for (const t of [-0.35, 0.35]) mb.cyl(along(t - 0.03), along(t + 0.03), 0.985, 16, MAT.RUST);
      mb.cyl(along(1), along(1.07), 0.3, 10, MAT.RUST);
      cb.box(cx - rad, y, cz - rad, cx + rad, y + 1.9, cz + rad);
    }
    // Antenna forest: bent masts, cross arms, a dish.
    const ant = place(tr.range(7, 10), -2.4, 1.0);
    if (ant) {
      for (let i = 0; i < 9; i++) {
        const ax = ant[0] + tr.range(-1.4, 1.4);
        const az = ant[1] + tr.range(-1.4, 1.4);
        if (!inRoof(ax, az, 0.3) || nearRoute(ax, y, az, 0.6)) continue;
        const h = tr.range(3, 9);
        const mid: V3 = [ax + tr.range(-0.2, 0.2), y + h * 0.55, az + tr.range(-0.2, 0.2)];
        const tip: V3 = tr.chance(0.55) ? [mid[0] + tr.range(-1.6, 1.6), y + h * tr.range(0.6, 0.85), mid[2] + tr.range(-1.6, 1.6)] : [ax, y + h, az];
        mb.beam([ax, y, az], mid, 0.08, 0.08, MAT.METAL);
        mb.beam(mid, tip, 0.05, 0.05, MAT.METAL);
        for (let k = 0; k < 3; k++) {
          const yy = y + h * (0.3 + k * 0.18);
          if (tr.chance(0.6)) mb.beam([ax - 0.5, yy, az], [ax + 0.5, yy, az], 0.035, 0.035, MAT.METAL);
        }
      }
      mb.obox([ant[0], y + 1.6, ant[1]], [0.7, 0.7, 0], [-0.7, 0.7, 0], [0, 0, 1], 0.05, 0.6, 0.6, MAT.METAL);
    }
    // Squatter shack near the outer corner.
    // (Roofs are 10-13 m across the view diagonal: fall back to nearer spots so the shack and its lamp exist.)
    const shD = tr.range(10, 12);
    const sh = place(shD, 2.4, 1.6) ?? place(shD * 0.75, 2.8, 1.4) ?? place(shD * 0.6, 3.4, 1.3);
    const bracket = sh ? shack(sh[0] - 1.2, y, sh[1] - 1, 2.4, 2.0, tr) : null;
    // Work lamp on a pole between the viewpoint and the tank (lights the tank's near side and the deck, source in
    // view), and a festoon of bulbs from the pole to the shack's bracket: someone lives up here.
    const pole = place(3.6, 1.9, 0.8);
    if (pole) {
      const [qx, qz] = pole;
      const top: V3 = [qx, y + 3.4, qz];
      const arm: V3 = [qx + dx * 0.55, y + 3.25, qz + dz * 0.55];
      mb.beam([qx, y, qz], top, 0.06, 0.06, MAT.METAL);
      mb.beam(top, arm, 0.04, 0.04, MAT.METAL);
      mb.box(arm[0] - 0.1, arm[1] - 0.16, arm[2] - 0.1, arm[0] + 0.1, arm[1] - 0.04, arm[2] + 0.1, MAT.METAL);
      mb.box(arm[0] - 0.06, arm[1] - 0.24, arm[2] - 0.06, arm[0] + 0.06, arm[1] - 0.16, arm[2] + 0.06, MAT.EMISSIVE_WARM);
      lights.push({ pos: { x: arm[0], y: arm[1] - 0.4, z: arm[2] }, color: [1.0, 0.72, 0.46], intensity: 4.5, distance: 9, priority: 4, kind: 'tungsten' });
      cb.box(qx - 0.06, y, qz - 0.06, qx + 0.06, y + 3.4, qz + 0.06);
      if (bracket) {
        // The span has no collider, so it must stay clear of the walking route (2.3 m headroom within 0.9 m of
        // it) and of the collapsed tank; otherwise the festoon is left out.
        const n = 8;
        const sag = 0.4;
        const at = (t: number): V3 => [top[0] + (bracket[0] - top[0]) * t, top[1] + (bracket[1] - top[1]) * t - sag * 4 * t * (1 - t), top[2] + (bracket[2] - top[2]) * t];
        let clear = true;
        for (let k = 0; k <= 32 && clear; k++) {
          const p = at(k / 32);
          const low = p[1] - 0.15 - y; // bulb bottoms hang ~0.11 m below the wire
          if (low < 2.3 && nearRoute(p[0], y, p[2], 0.9)) clear = false;
          // Collapsed tank: tilted box reaching x cx+0.2 +- 1.48, z cz +- 1.1, up to 2.4 m.
          if (tank && low < 2.55 && Math.abs(p[0] - tank[0] - 0.2) < 1.6 && Math.abs(p[2] - tank[1]) < 1.2) clear = false;
        }
        if (clear) {
          let prev: V3 = top;
          for (let k = 1; k <= n; k++) {
            const p = at(k / n);
            mb.beam(prev, p, 0.012, 0.012, MAT.METAL);
            if (k < n) {
              mb.box(p[0] - 0.035, p[1] - 0.11, p[2] - 0.035, p[0] + 0.035, p[1] - 0.04, p[2] + 0.035, MAT.EMISSIVE_WARM);
              if (k % 2 === 0) lights.push({ pos: { x: p[0], y: p[1] - 0.2, z: p[2] }, color: [1.0, 0.7, 0.42], intensity: 1.4, distance: 4.5, priority: 2, kind: 'tungsten' });
            }
            prev = p;
          }
        }
      }
    }
  }

  function exclude(t: Tower): boolean {
    return t === S;
  }

  // ---------------------------------------------------------------------------------------------
  // Collapsed tower: cross-section of slabs, columns, partitions; rubble cone in the courtyard.
  function buildCollapse(t: Tower): void {
    const info = t.collapse!;
    const r = t.rect;
    const W = info.face === 'W';
    const depth = rectW(r);
    // x for a depth d measured from the lost face.
    const X = (d: number) => (W ? r.x0 + d : r.x1 - d);
    const xr = (d0: number, d1: number): [number, number] => (W ? [X(d0), X(d1)] : [X(d1), X(d0)]);
    const tr = new Rng(layout.seed, 2000 + t.id);
    const segs = Math.max(2, Math.round(rectD(r) / BAY));
    const segLen = rectD(r) / segs;
    const lossAt = (f: number, s: number) => {
      const l = info.loss[Math.min(f, info.loss.length - 1)];
      if (!Number.isFinite(l)) return Infinity;
      return Math.min(depth - 1.2, Math.max(0, l + (hash3f(t.id, f, s) - 0.4) * 2.4));
    };
    const wallT = 0.3;
    const mat = MAT.CONCRETE_DARK;
    for (let f = 0; f < t.floors; f++) {
      const y0 = f * FLOOR_H;
      const y1 = y0 + FLOOR_H;
      const gone = f > info.intactFloors;
      // Slab at the bottom of storey f (f = 0: ground slab), segment by segment with a ragged edge.
      for (let s = 0; s < segs; s++) {
        const z0 = r.z0 + s * segLen;
        const z1 = z0 + segLen;
        const l = lossAt(f, s);
        if (!Number.isFinite(l)) {
          // Stumps of the slab at the back wall.
          if (f <= info.intactFloors + 2 && hash3f(t.id, f, s + 50) < 0.5) {
            const [a, b] = xr(depth - tr.range(0.4, 1.4), depth);
            solid(a, y0 - 0.3, z0, b, y0, z1, MAT.SLAB, [], { segU: BAY, segV: 9 });
          }
          continue;
        }
        const [a, b] = xr(l, depth);
        if (f > 0) solid(a, y0 - 0.3, z0, b, y0, z1, MAT.SLAB, [], { segU: BAY, segV: 9 });
        else solid(a, -0.02, z0, b, 0.0, z1, MAT.SLAB, ['ny'], { segU: BAY, segV: 9 });
        // Some slab tips hang down where they broke.
        if (f > 1 && hash3f(t.id, f, s + 99) < 0.25 && l > 1) {
          const ang = tr.range(0.35, 0.8) * (W ? 1 : -1);
          const len = tr.range(0.8, 1.8);
          const ca = dcos(ang);
          const sa = dsin(ang);
          const ex = X(l);
          const dir: V3 = [W ? -ca : ca, -Math.abs(sa), 0];
          mb.obox([ex + dir[0] * len * 0.5, y0 - 0.15 + dir[1] * len * 0.5, (z0 + z1) / 2], dir, [-dir[1] * (W ? -1 : 1), Math.abs(dir[0]), 0], [0, 0, 1], len / 2, 0.15, segLen / 2 - 0.02, MAT.SLAB);
        }
      }
      if (gone) {
        // Above the intact floors only broken column stumps and a ragged piece of back wall remain.
        if (f <= info.intactFloors + 2) {
          const h = tr.range(0.5, 2.2);
          const [a, b] = xr(depth - wallT, depth);
          const zz = tr.range(r.z0, r.z1 - 3);
          solid(a, y0, zz, b, y0 + h, zz + tr.range(1.2, 3.6), mat);
        }
        continue;
      }
      // Back wall, full storey.
      {
        const [a, b] = xr(depth - wallT, depth);
        solid(a, y0, r.z0, b, y1, r.z1, mat, ['ny']);
      }
      // Side walls: cut back past the deeper of the two slab losses (ragged per storey).
      const lw = Math.min(depth - 0.6, Math.max(lossAt(f, 0), lossAt(f + 1, 0), lossAt(f, segs - 1), lossAt(f + 1, segs - 1)) + tr.range(-0.6, 0.6));
      if (Number.isFinite(lw)) {
        const [a, b] = xr(Math.max(0, lw), depth - wallT);
        solid(a, y0, r.z0, b, y1, r.z0 + wallT, mat, ['ny']);
        solid(a, y0, r.z1 - wallT, b, y1, r.z1, mat, ['ny']);
      }
      // Columns on a 3.6 m grid; broken where the slab above is gone.
      for (let cd = 1.8; cd < depth - 0.6; cd += 3.6) {
        for (let cz = r.z0 + 1.8; cz < r.z1 - 0.6; cz += 3.6) {
          const s = Math.min(segs - 1, Math.floor((cz - r.z0) / segLen));
          if (cd < lossAt(f, s)) continue;
          const above = lossAt(f + 1, s);
          const h = cd >= above ? FLOOR_H - 0.3 : tr.range(0.4, 1.8);
          const cx = X(cd);
          solid(cx - 0.2, y0, cz - 0.2, cx + 0.2, y0 + h, cz + 0.2, mat, ['ny'], { segU: 9, segV: 9 });
          if (cd < above) {
            // Rebar sticking out of the broken column top.
            for (let k = 0; k < 4; k++) {
              const ox = (k % 2 ? 0.12 : -0.12);
              const oz = (k < 2 ? 0.12 : -0.12);
              mb.beam([cx + ox, y0 + h, cz + oz], [cx + ox + tr.range(-0.25, 0.25), y0 + h + tr.range(0.3, 0.8), cz + oz + tr.range(-0.25, 0.25)], 0.025, 0.025, MAT.RUST);
            }
          }
        }
      }
      // Interior partitions (room cross-sections), partial height.
      for (let pz = r.z0 + tr.range(2.4, 4.2); pz < r.z1 - 1.8; pz += tr.range(3.0, 4.8)) {
        const s = Math.min(segs - 1, Math.floor((pz - r.z0) / segLen));
        const l = Math.max(lossAt(f, s), lossAt(f + 1, s));
        if (!Number.isFinite(l) || l > depth - 2) continue;
        const [a, b] = xr(l + tr.range(0, 1.2), depth - wallT);
        const h = tr.chance(0.7) ? FLOOR_H - 0.3 : tr.range(0.8, 2.2);
        solid(a, y0, pz, b, y0 + h, pz + 0.12, MAT.PLASTER, ['ny']);
      }
    }
    // Roof slab remnant on the last intact floor is the slab of floor intact+1 (handled above as stumps).
    // Rubble cone spilling into the courtyard.
    const faceX = X(0);
    const out = W ? -1 : 1;
    const H = tr.range(2.2, 3.0);
    const Rr = tr.range(3.6, 4.8);
    const ccz = tr.range(r.z0 + 3, r.z1 - 3);
    const cell = 0.6;
    const baseY = (x: number, z: number) => (x > pool.x0 && x < pool.x1 && z > pool.z0 && z < pool.z1 ? fy : 0);
    const hAt = (x: number, z: number) => {
      // Elongated along the face, leaning against it.
      const dx = (x - faceX) * out * -1; // positive inside the tower
      const dz = (z - ccz) / 1.6;
      const rr = dhypot(Math.max(0, -dx) * 1.0 + Math.max(0, dx) * 0.6, dz);
      const n = (hash3f(Math.round(x / cell), Math.round(z / cell), 77) - 0.5) * 0.5;
      const k = Math.max(0, 1 - rr / Rr);
      return H * k * Math.sqrt(k) + n * Math.min(1, H * (1 - rr / Rr)); // k^1.5 via exact sqrt (no pow)
    };
    const ground0 = groundAt;
    groundAt = (x, z) => Math.max(ground0(x, z), baseY(x, z) + hAt(x, z) - 0.05);
    const gx0 = faceX - Rr * 1.1;
    const gx1 = faceX + Rr * 1.1;
    for (let z = ccz - Rr * 1.7; z < ccz + Rr * 1.7; z += cell) {
      for (let x = gx0; x < gx1; x += cell) {
        const ys = [hAt(x, z), hAt(x + cell, z), hAt(x + cell, z + cell), hAt(x, z + cell)].map((h, i) => {
          const px = x + (i === 1 || i === 2 ? cell : 0);
          const pz = z + (i >= 2 ? cell : 0);
          return Math.max(baseY(px, pz) - 0.05, baseY(px, pz) + h - 0.05);
        });
        const cxm = x + cell / 2;
        const czm = z + cell / 2;
        if (Math.max(...ys) - baseY(cxm, czm) < 0.05) continue;
        if (Math.abs(czm) > HALF + 2 || (layout.towers.some((o) => o !== t && cxm > o.rect.x0 && cxm < o.rect.x1 && czm > o.rect.z0 && czm < o.rect.z1))) continue;
        const p0: V3 = [x, ys[3], z + cell];
        const p1: V3 = [x + cell, ys[2], z + cell];
        const p2: V3 = [x + cell, ys[1], z];
        const p3: V3 = [x, ys[0], z];
        const ux = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const uz = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]];
        const n: V3 = [ux[1] * uz[2] - ux[2] * uz[1], ux[2] * uz[0] - ux[0] * uz[2], ux[0] * uz[1] - ux[1] * uz[0]];
        const nl = dhypot(n[0], n[1], n[2]) || 1;
        mb.rawQuad(p0, p1, p2, p3, [n[0] / nl, n[1] / nl, n[2] / nl], MAT.RUBBLE);
        cb.quad(p0, p1, p2, p3);
      }
    }
    // Chunks of slab and debris on and around the cone.
    for (let i = 0; i < 26; i++) {
      const ang = tr.range(0, Math.PI * 2);
      const rad = tr.range(0, Rr * 1.1);
      const x = faceX + dcos(ang) * rad * (dcos(ang) * out > 0 ? 1 : 0.4);
      const z = ccz + dsin(ang) * rad * 1.5;
      if (Math.abs(z) > HALF) continue;
      const y = baseY(x, z) + Math.max(0, hAt(x, z)) - 0.1;
      const s = tr.range(0.3, 1.4);
      const a = tr.range(0, Math.PI);
      const tilt = tr.range(-0.6, 0.6);
      const ax: V3 = [dcos(a) * dcos(tilt), dsin(tilt), dsin(a) * dcos(tilt)];
      const up: V3 = [-dsin(tilt) * dcos(a), dcos(tilt), -dsin(tilt) * dsin(a)];
      const dz: V3 = [ax[1] * up[2] - ax[2] * up[1], ax[2] * up[0] - ax[0] * up[2], ax[0] * up[1] - ax[1] * up[0]];
      mb.obox([x, y, z], ax, up, dz, s, tr.range(0.08, 0.2), s * tr.range(0.4, 1), tr.chance(0.7) ? MAT.SLAB : MAT.RUBBLE);
    }
    // Loose cables hanging from the slab edges.
    for (let f = 2; f <= info.intactFloors; f += 2) {
      const s = tr.int(0, segs - 1);
      const l = lossAt(f, s);
      if (!Number.isFinite(l)) continue;
      const z = r.z0 + (s + 0.5) * segLen;
      const x = X(l);
      mb.beam([x, f * FLOOR_H - 0.3, z], [x + tr.range(-0.3, 0.3), f * FLOOR_H - tr.range(2, 5), z + tr.range(-0.5, 0.5)], 0.03, 0.03, MAT.METAL);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Stair core
  {
    const cr = core.rect;
    const doorE = core.doorFace === 'E';
    const wt = core.wall;
    const openingsDoor: Opening[] = [
      { u0: fr.doorZ[0], u1: fr.doorZ[1], y0: 0, y1: CORE.doorH },
      { u0: fr.doorZ[0], u1: fr.doorZ[1], y0: core.catwalkFloor * FLOOR_H, y1: core.catwalkFloor * FLOOR_H + CORE.doorH },
    ];
    for (let f = 0; f < S.floors; f++) {
      const ym = f * FLOOR_H + 1.5;
      openingsDoor.push({ u0: fr.zMid + 0.15, u1: fr.inner.z1 - 0.15, y0: ym + 0.9, y1: ym + 2.1 });
    }
    const openingsInner: Opening[] = [{ u0: fr.doorZ[0], u1: fr.doorZ[1], y0: S.height, y1: S.height + CORE.doorH }];
    const cxm = (cr.x0 + cr.x1) / 2;
    const openingsN: Opening[] = [{ u0: fr.bridgeX[0], u1: fr.bridgeX[1], y0: core.bridgeFloor * FLOOR_H, y1: core.bridgeFloor * FLOOR_H + CORE.doorH }];
    for (let f = 1; f < S.floors; f++) {
      if (f === core.bridgeFloor) continue;
      openingsN.push({ u0: cxm - 0.45, u1: cxm + 0.45, y0: f * FLOOR_H + 1.0, y1: f * FLOOR_H + 1.9 });
    }
    // door-face wall, inner wall, north wall, south wall
    if (doorE) {
      wall(cr.x1 - wt, cr.z0, cr.x1, cr.z1, 0, coreTop, 'z', openingsDoor, MAT.PAINTED_WALL);
      wall(cr.x0, cr.z0, cr.x0 + wt, cr.z1, 0, coreTop, 'z', openingsInner, MAT.PAINTED_WALL);
    } else {
      wall(cr.x0, cr.z0, cr.x0 + wt, cr.z1, 0, coreTop, 'z', openingsDoor, MAT.PAINTED_WALL);
      wall(cr.x1 - wt, cr.z0, cr.x1, cr.z1, 0, coreTop, 'z', openingsInner, MAT.PAINTED_WALL);
    }
    wall(cr.x0 + wt, cr.z0, cr.x1 - wt, cr.z0 + wt, 0, coreTop, 'x', openingsN, MAT.PAINTED_WALL);
    wall(cr.x0 + wt, cr.z1 - wt, cr.x1 - wt, cr.z1, 0, coreTop, 'x', [], MAT.PAINTED_WALL);
    solid(cr.x0 - 0.1, coreTop, cr.z0 - 0.1, cr.x1 + 0.1, coreTop + 0.25, cr.z1 + 0.1, MAT.SLAB, [], { segU: 9, segV: 9 });
    const inn = fr.inner;
    const r = 1.5 / CORE.risers;
    const t = CORE.tread;
    // Ground floor slab of the core.
    // Landings: tiled tops, concrete edges and soffits.
    const landing = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, skip: string[] = []) => {
      mb.box(x0, y0, z0, x1, y1, z1, MAT.SLAB, { segU: BAY, segV: BAY, skip, matTop: MAT.TILE });
      cb.box(x0, y0, z0, x1, y1, z1);
    };
    landing(inn.x0, -0.1, inn.z0, inn.x1, 0, inn.z1, ['ny']);
    for (let f = 0; f <= core.topFloor; f++) {
      const y = f * FLOOR_H;
      if (f > 0) landing(inn.x0, y - 0.2, inn.z0, inn.x1, y, fr.zLand);
      if (f === core.topFloor) break;
      const ym = y + 1.5;
      landing(inn.x0, ym - 0.2, fr.zMid, inn.x1, ym, inn.z1);
      // Flights: steps + inclined soffit slab. Collision uses ramps through the tread midpoints.
      const [a0, a1] = fr.lane1;
      const [b0, b1] = fr.lane2;
      for (let i = 0; i < CORE.risers; i++) {
        mb.box(a0, y + i * r - 0.05, fr.zLand + i * t, a1, y + (i + 1) * r, fr.zLand + (i + 1) * t, MAT.CONCRETE, { skip: ['ny'] });
        mb.box(b0, ym + i * r - 0.05, fr.zMid - (i + 1) * t, b1, ym + (i + 1) * r, fr.zMid - i * t, MAT.CONCRETE, { skip: ['ny'] });
      }
      mb.beam([(a0 + a1) / 2, y - 0.12 + 0.1, fr.zLand + 0.18], [(a0 + a1) / 2, ym - 0.12 - 0.1, fr.zMid - 0.18], a1 - a0 - 0.02, 0.16, MAT.CONCRETE_DARK);
      mb.beam([(b0 + b1) / 2, ym - 0.12 + 0.1, fr.zMid - 0.18], [(b0 + b1) / 2, y + FLOOR_H - 0.12 - 0.1, fr.zLand + 0.18], b1 - b0 - 0.02, 0.16, MAT.CONCRETE_DARK);
      cb.beam([(a0 + a1) / 2, y - 0.05, fr.zLand - t / 2], [(a0 + a1) / 2, ym - 0.05, fr.zMid - t / 2], a1 - a0, 0.1);
      cb.beam([(b0 + b1) / 2, ym - 0.05, fr.zMid + t / 2], [(b0 + b1) / 2, y + FLOOR_H - 0.05, fr.zLand + t / 2], b1 - b0, 0.1);
      // Top treads (between the ramp ends and the landings).
      cb.box(a0, ym - 0.1, fr.zMid - t / 2 - 0.02, a1, ym, fr.zMid + 0.02);
      cb.box(b0, y + FLOOR_H - 0.1, fr.zLand - 0.02, b1, y + FLOOR_H, fr.zLand + t / 2 + 0.02);
      // Railings along the well.
      const wa = doorE ? a1 : a0; // well-side edge of lane 1
      const wb = doorE ? b0 : b1;
      const railH = 1.0;
      mb.beam([wa, y + railH, fr.zLand], [wa, ym + railH, fr.zMid], 0.05, 0.05, MAT.METAL);
      mb.beam([wb, ym + railH, fr.zMid], [wb, y + FLOOR_H + railH, fr.zLand], 0.05, 0.05, MAT.METAL);
      for (let k = 0; k <= 3; k++) {
        const z = fr.zLand + ((fr.zMid - fr.zLand) * k) / 3;
        const yy = y + (1.5 * k) / 3;
        mb.beam([wa, yy, z], [wa, yy + railH, z], 0.04, 0.04, MAT.METAL);
        mb.beam([wb, ym + 1.5 - (1.5 * k) / 3, z], [wb, ym + 1.5 - (1.5 * k) / 3 + railH, z], 0.04, 0.04, MAT.METAL);
      }
      mb.beam([wa, ym + railH, fr.zMid], [wb, ym + railH, fr.zMid], 0.05, 0.05, MAT.METAL);
      // Invisible (see-through rails must not occlude AO), 2 m tall so a jump can't clear them.
      cb.invisible(() => {
        // Ends trimmed 0.6 m: a sloped box's end face leans ~0.5 m past its endpoint at head height.
        const dzr = 0.6 * Math.sign(fr.zMid - fr.zLand);
        cb.beam([wa, y + 1.0 + 0.33, fr.zLand + dzr], [wa, ym + 1.0 - 0.33, fr.zMid - dzr], 0.06, 2.0);
        cb.beam([wb, ym + 1.0 + 0.33, fr.zMid - dzr], [wb, y + FLOOR_H + 1.0 - 0.33, fr.zLand + dzr], 0.06, 2.0);
      });
      // Fluorescent tubes: one over each floor landing and each mid landing; some are dead.
      const tubeX0 = inn.x0 + 0.5;
      const tubeX1 = inn.x1 - 0.5;
      const landZ = (inn.z0 + fr.zLand) / 2;
      const midZ = (fr.zMid + inn.z1) / 2;
      for (const [ty, tz, k] of [[y + 2.62, landZ, 0], [ym + 2.62, midZ, 1]] as [number, number, number][]) {
        // Dead tubes only above floor 2 (the stairwell viewpoint looks at floors 1-2).
        const dead = f > 2 && hash3f(layout.seed, f * 2 + k, 31) < 0.15;
        mb.box(tubeX0, ty, tz - 0.05, tubeX1, ty + 0.06, tz + 0.05, MAT.METAL, { skip: ['ny'] });
        mb.beam([tubeX0 + 0.05, ty - 0.02, tz], [tubeX1 - 0.05, ty - 0.02, tz], 0.045, 0.045, dead ? MAT.GLASS : MAT.EMISSIVE_GREEN);
        if (!dead) {
          lights.push({
            pos: { x: (inn.x0 + inn.x1) / 2, y: ty - 0.25, z: tz },
            color: [0.55, 1.0, 0.6],
            intensity: 2.0,
            distance: 3.0,
            priority: f < 3 ? 3 : 1,
            kind: 'fluoro',
          });
        }
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Walkways (catwalk, bridges)
  for (const w of circ.walkways) buildWalkway(w);

  function buildWalkway(w: Walkway): void {
    const r = w.rect;
    const y = w.y;
    solid(r.x0, y - 0.12, r.z0, r.x1, y, r.z1, MAT.METAL, [], { segU: BAY, segV: 9 });
    const railH = 1.05;
    const along = rectW(r) > rectD(r) ? 'x' : 'z';
    for (const side of w.rails) {
      let p: V3, q: V3;
      if (side === 'E') { p = [r.x1 - 0.03, y, r.z0]; q = [r.x1 - 0.03, y, r.z1]; }
      else if (side === 'W') { p = [r.x0 + 0.03, y, r.z0]; q = [r.x0 + 0.03, y, r.z1]; }
      else if (side === 'N') { p = [r.x0, y, r.z0 + 0.03]; q = [r.x1, y, r.z0 + 0.03]; }
      else { p = [r.x0, y, r.z1 - 0.03]; q = [r.x1, y, r.z1 - 0.03]; }
      const len = dhypot(q[0] - p[0], q[2] - p[2]);
      const n = Math.max(1, Math.round(len / 1.2));
      for (let i = 0; i <= n; i++) {
        const f = i / n;
        const x = p[0] + (q[0] - p[0]) * f;
        const z = p[2] + (q[2] - p[2]) * f;
        mb.beam([x, y, z], [x, y + railH, z], 0.05, 0.05, MAT.METAL);
      }
      mb.beam([p[0], y + railH, p[2]], [q[0], y + railH, q[2]], 0.06, 0.05, MAT.METAL);
      mb.beam([p[0], y + 0.55, p[2]], [q[0], y + 0.55, q[2]], 0.035, 0.035, MAT.METAL);
      // Collider is 2.6 m tall (invisible above the 1.05 m rail): no jump, even chained off a crate, clears it.
      // Invisible for the AO bake: the real rail is see-through posts and bars.
      cb.invisible(() => cb.beam([p[0], y + 1.3, p[2]], [q[0], y + 1.3, q[2]], 0.06, 2.6));
    }
    // Under-deck stringers / brackets.
    if (w.kind === 'bridge') {
      if (along === 'z') {
        mb.beam([r.x0 + 0.1, y - 0.3, r.z0], [r.x0 + 0.1, y - 0.3, r.z1], 0.12, 0.3, MAT.RUST);
        mb.beam([r.x1 - 0.1, y - 0.3, r.z0], [r.x1 - 0.1, y - 0.3, r.z1], 0.12, 0.3, MAT.RUST);
      } else {
        mb.beam([r.x0, y - 0.3, r.z0 + 0.1], [r.x1, y - 0.3, r.z0 + 0.1], 0.12, 0.3, MAT.RUST);
        mb.beam([r.x0, y - 0.3, r.z1 - 0.1], [r.x1, y - 0.3, r.z1 - 0.1], 0.12, 0.3, MAT.RUST);
      }
    } else {
      const doorE = core.doorFace === 'E';
      const wx = doorE ? r.x0 : r.x1;
      const ox = doorE ? r.x1 - 0.1 : r.x0 + 0.1;
      for (let z = r.z0 + 0.6; z < r.z1; z += 2.4) mb.beam([wx, y - 1.4, z], [ox, y - 0.1, z], 0.08, 0.08, MAT.RUST);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Market stalls under tarps.
  {
    const m = layout.market;
    const tr = new Rng(layout.seed, 3000);
    const lanes: { x: number; dir: number }[] = [
      { x: m.x0, dir: 1 },
      { x: m.x1, dir: -1 },
    ];
    for (const lane of lanes) {
      let z = m.z0 + 0.6;
      while (z < m.z1 - 1.8) {
        const w = tr.range(1.8, 2.6);
        const z1 = Math.min(m.z1 - 0.3, z + w);
        const d = tr.range(1.0, 1.4);
        const xo = lane.x;
        const xi = lane.x + lane.dir * d;
        const [x0, x1] = lane.dir > 0 ? [xo, xi] : [xi, xo];
        // Keep the walking route clear (alley mouth, path to the courtyard).
        const clear = (px: number, pz: number) => !nearRoute(px, 0, pz, 0.75);
        if (!clear(xi, z) || !clear(xi, z1) || !clear(xi, (z + z1) / 2)) {
          z = z1 + 0.4;
          continue;
        }
        // counter + back shelf
        solid(x0, 0, z + 0.1, x1, 0.95, z1 - 0.1, tr.chance(0.5) ? MAT.METAL : MAT.PLASTER, ['ny'], { segU: 9, segV: 9 });
        const [s0, s1] = lane.dir > 0 ? [xo, xo + 0.4] : [xo - 0.4, xo];
        solid(s0, 0.95, z + 0.1, s1, 1.9, z1 - 0.1, MAT.METAL, ['ny'], { segU: 9, segV: 9 });
        // posts
        const hi = tr.range(2.6, 2.9);
        const lo = hi - tr.range(0.35, 0.6);
        const front = lane.x + lane.dir * (d + 0.7);
        for (const zz of [z + 0.12, z1 - 0.12]) {
          mb.beam([xo + lane.dir * 0.1, 0, zz], [xo + lane.dir * 0.1, hi, zz], 0.06, 0.06, MAT.METAL);
          mb.beam([front, 0, zz], [front, lo, zz], 0.05, 0.05, MAT.METAL);
        }
        // tarp, sagging slightly, both faces
        const pA: V3 = [xo, hi + 0.02, z];
        const pB: V3 = [front + lane.dir * 0.3, lo - 0.05, z];
        const pC: V3 = [front + lane.dir * 0.3, lo - 0.05, z1];
        const pD: V3 = [xo, hi + 0.02, z1];
        const ny = 1;
        const nx = lane.dir * (hi - lo) / (d + 1.0);
        const nl = dhypot(nx, ny);
        const up: V3 = [nx / nl, ny / nl, 0];
        if (lane.dir > 0) {
          mb.rawQuad(pA, pD, pC, pB, up, MAT.TARP);
          mb.rawQuad(pA, pB, pC, pD, [-up[0], -up[1], 0], MAT.TARP);
        } else {
          mb.rawQuad(pA, pB, pC, pD, up, MAT.TARP);
          mb.rawQuad(pA, pD, pC, pB, [-up[0], -up[1], 0], MAT.TARP);
        }
        // lantern under the tarp front edge
        const lz = (z + z1) / 2;
        const lx = front - lane.dir * 0.2;
        mb.beam([lx, lo - 0.05, lz], [lx, lo - 0.35, lz], 0.01, 0.01, MAT.METAL);
        mb.box(lx - 0.14, lo - 0.65, lz - 0.14, lx + 0.14, lo - 0.35, lz + 0.14, MAT.EMISSIVE_WARM);
        lights.push({ pos: { x: lx, y: lo - 0.6, z: lz }, color: [1.0, 0.62, 0.3], intensity: 1.8, distance: 5, priority: 3, kind: 'lantern' });
        // crates
        if (tr.chance(0.6) && clear(xi + lane.dir * 0.35, z1 - 0.45)) {
          const cx = xi + lane.dir * 0.35;
          solid(cx - 0.25, 0, z1 - 0.7, cx + 0.25, 0.45, z1 - 0.2, MAT.PLASTER, ['ny'], { segU: 9, segV: 9 });
        }
        z = z1 + tr.range(0.2, 0.6);
      }
    }
  }

  // Strung tarps across the market aisle (sagging, 2.9-3.4 m), so the market reads as one covered space.
  {
    const m = layout.market;
    const tr = new Rng(layout.seed, 3100);
    for (let z = m.z0 + tr.range(0.8, 2.0); z < m.z1 - 2.0; z += tr.range(2.6, 3.8)) {
      const d = tr.range(1.6, 2.4);
      const yE = tr.range(3.1, 3.4);
      const sag = tr.range(0.25, 0.45);
      const xm = (m.x0 + m.x1) / 2;
      const segs: [number, number][] = [[m.x0 + 0.2, yE], [xm, yE - sag], [m.x1 - 0.2, yE + tr.range(-0.2, 0.2)]];
      for (let i = 0; i + 1 < segs.length; i++) {
        const [xa, ya] = segs[i];
        const [xb, yb] = segs[i + 1];
        const nx = -(yb - ya);
        const ny = xb - xa;
        const nl = dhypot(nx, ny);
        const n: V3 = [nx / nl, ny / nl, 0];
        mb.rawQuad([xa, ya, z + d], [xb, yb, z + d], [xb, yb, z], [xa, ya, z], n, MAT.TARP);
        mb.rawQuad([xa, ya, z], [xb, yb, z], [xb, yb, z + d], [xa, ya, z + d], [-n[0], -n[1], 0], MAT.TARP);
      }
      // the rope it hangs from
      mb.beam([m.x0, yE + 0.05, z + d / 2], [xm, yE - sag + 0.05, z + d / 2], 0.015, 0.015, MAT.METAL);
      mb.beam([xm, yE - sag + 0.05, z + d / 2], [m.x1, yE + 0.05, z + d / 2], 0.015, 0.015, MAT.METAL);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Sign blanks on faces fronting open space (blockout for Phase 4 signage) + neon lights.
  // Blade signs project perpendicular to the wall in vertical stacks (3-15 m), so the overhead layering of
  // the alley and the courtyard's reflections are designed now; Phase 4 swaps the blanks for SDF neon.
  // Planned before the towers (planSigns, D7 sign reservations); emitted here.
  {
    const sign = (f: OpenFace, a: number, y0: number, blade: boolean, h: number, wdt: number, lit: boolean, ci: number): void => {
      const [mat, col] = NEON[ci];
      const nx = f.face === 'E' ? 1 : f.face === 'W' ? -1 : 0;
      const nz = f.face === 'S' ? 1 : f.face === 'N' ? -1 : 0;
      const plane = f.plane;
      const th = blade ? 0.22 : 0.18;
      const e = 0.012;
      if (blade) {
        const out0 = 0.15;
        const out1 = out0 + wdt;
        const [x0, x1] = nx !== 0 ? (nx > 0 ? [plane + out0, plane + out1] : [plane - out1, plane - out0]) : [a, a + th];
        const [z0, z1] = nz !== 0 ? (nz > 0 ? [plane + out0, plane + out1] : [plane - out1, plane - out0]) : [a, a + th];
        mb.box(x0, y0, z0, x1, y0 + h, z1, MAT.METAL);
        const fm = lit ? mat : MAT.METAL; // dead tube face: rough, no mirror glints
        if (nx !== 0) {
          mb.box(x0 + 0.06, y0 + 0.08, z0 - e, x1 - 0.06, y0 + h - 0.08, z0, fm, { skip: ['pz'] });
          mb.box(x0 + 0.06, y0 + 0.08, z1, x1 - 0.06, y0 + h - 0.08, z1 + e, fm, { skip: ['nz'] });
        } else {
          mb.box(x0 - e, y0 + 0.08, z0 + 0.06, x0, y0 + h - 0.08, z1 - 0.06, fm, { skip: ['px'] });
          mb.box(x1, y0 + 0.08, z0 + 0.06, x1 + e, y0 + h - 0.08, z1 - 0.06, fm, { skip: ['nx'] });
        }
        const by = y0 + h + 0.15;
        const mid = nx !== 0 ? (z0 + z1) / 2 : (x0 + x1) / 2;
        if (nx !== 0) mb.beam([plane, by, mid], [plane + nx * (out1 + 0.05), by, mid], 0.05, 0.05, MAT.METAL);
        else mb.beam([mid, by, plane], [mid, by, plane + nz * (out1 + 0.05)], 0.05, 0.05, MAT.METAL);
        if (lit) {
          // One light 0.5 m off each lit face, so both the blade's neighbour walls and the street get colour.
          // Tall blades (> 2.5 m) get two points per face so the wash is a vertical strip, not a round blob.
          const ys = h > 2.5 ? [0.3, 0.7] : [0.5];
          const I = ((1.2 + h * 0.4) * 2.2) / Math.sqrt(ys.length);
          for (const s of [-1, 1]) {
            const lx = nx !== 0 ? (x0 + x1) / 2 : (s < 0 ? x0 - 0.5 : x1 + 0.5);
            const lz = nx !== 0 ? (s < 0 ? z0 - 0.5 : z1 + 0.5) : (z0 + z1) / 2;
            for (const fy of ys) lights.push({ pos: { x: lx, y: y0 + h * fy, z: lz }, color: col, intensity: I, distance: 7, priority: 2, kind: 'neon' });
          }
        }
      } else {
        const a1 = Math.min(f.a1 - 0.2, a + wdt);
        if (nx !== 0) {
          const [x0, x1] = nx > 0 ? [plane, plane + th] : [plane - th, plane];
          mb.box(x0, y0, a, x1, y0 + h, a1, MAT.METAL);
          const fx = nx > 0 ? x1 : x0 - e;
          mb.box(fx, y0 + 0.08, a + 0.08, fx + e, y0 + h - 0.08, a1 - 0.08, lit ? mat : MAT.METAL, { skip: [nx > 0 ? 'nx' : 'px'] });
        } else {
          const [z0, z1] = nz > 0 ? [plane, plane + th] : [plane - th, plane];
          mb.box(a, y0, z0, a1, y0 + h, z1, MAT.METAL);
          const fz = nz > 0 ? z1 : z0 - e;
          mb.box(a + 0.08, y0 + 0.08, fz, a1 - 0.08, y0 + h - 0.08, fz + e, lit ? mat : MAT.METAL, { skip: [nz > 0 ? 'nz' : 'pz'] });
        }
        if (lit) {
          // Points every ~1.6 m along the sign, 0.6 m off the wall: the wall around the sign takes its colour.
          const n = Math.max(1, Math.round((a1 - a) / 1.6));
          for (let k = 0; k < n; k++) {
            const t = a + ((k + 0.5) / n) * (a1 - a);
            const lx = nx !== 0 ? plane + nx * 0.6 : t;
            const lz = nz !== 0 ? plane + nz * 0.6 : t;
            lights.push({ pos: { x: lx, y: y0 + h / 2, z: lz }, color: col, intensity: (4 + h * 1.6) / Math.sqrt(n), distance: 7, priority: 2, kind: 'neon' });
          }
        }
      }
    };
    for (const sp of signPlan.specs) sign(sp.f, sp.a, sp.y0, sp.blade, sp.h, sp.wdt, sp.lit, sp.ci);
  }

  /** Sign placement (Phase 1 logic, same random stream): specs to emit later and reservations per tower face. */
  function planSigns(): { specs: SignSpec[]; res: Map<string, Reservation[]> } {
    const tr = new Rng(layout.seed, 4000);
    const specs: SignSpec[] = [];
    const res = new Map<string, Reservation[]>();
    const cw = circ.walkways.find((w) => w.kind === 'catwalk')!;
    for (const f of openFaces(layout)) {
      const t = f.tower;
      if (t === C) continue;
      const alive = t.dead < 0.5 ? 1 : 0.45;
      const isStairDoorFace = t === S && f.face === core.doorFace;
      let a = f.a0 + tr.range(0.3, 1.2);
      while (a < f.a1 - 0.8) {
        const blade = tr.chance(f.kind === 'alley' ? 0.85 : f.kind === 'gap' ? 0.5 : 0.65);
        const rows = f.kind === 'gap' ? 6 : blade ? tr.int(1, 3) : tr.int(1, 2);
        let y = f.kind === 'courtyard' ? tr.range(2.8, 4.0) : tr.range(3.2, 5.0);
        // Gap faces: stacks spread over the whole canyon height so the bridge view sees signs at every depth.
        const gapStep = f.kind === 'gap' ? (Math.min(t.height, layout.towers[layout.rooftopId].height) - 6) / 5 : 0;
        if (f.kind === 'gap') y = tr.range(3.2, 3.2 + gapStep);
        let wdtUsed = 0;
        for (let k = 0; k < rows; k++) {
          const h = blade ? tr.range(1.8, 4.2) : tr.range(0.7, 1.2);
          const wdt = blade ? tr.range(0.7, 1.1) : tr.range(1.8, 3.2);
          wdtUsed = Math.max(wdtUsed, wdt);
          const y1 = y + h;
          if (y1 > Math.min(t.height - 1, f.kind === 'gap' ? layout.towers[layout.rooftopId].height - 2 : 16)) break;
          const blocked =
            cantileverDepth(t, f.face, a, y - 0.3, y1 + 0.5) > 0 ||
            (isStairDoorFace && (a < core.rect.z1 + 0.4 || (y < cw.y + 2.6 && y1 > cw.y - 0.6)));
          // Courtyard faces below 10 m and the stair tower's gap face are always lit: the courtyard reflection
          // and the bridge view are composed around them.
          const mustLight = f.kind === 'courtyard' || (f.kind === 'gap' && t === S);
          if (!blocked) {
            const lit = mustLight || tr.chance(0.88 * alive);
            const ci = tr.int(0, NEON.length - 1);
            specs.push({ f, a, y0: y, blade, h, wdt, lit, ci });
            const th = blade ? 0.22 : 0.18;
            const key = `${t.id}:${f.face}`;
            if (!res.has(key)) res.set(key, []);
            res.get(key)!.push(blade ? { a0: a, a1: a + th, y0: y, y1: y + h + 0.3 } : { a0: a, a1: Math.min(f.a1 - 0.2, a + wdt), y0: y, y1: y + h });
          }
          y = f.kind === 'gap' ? y + gapStep : y1 + tr.range(0.7, 2.6);
        }
        const dense = f.kind === 'courtyard' ? 0.65 : 1;
        // Blades keep >= 1.02 m apart (0.22 m blade + its 0.5 m side light + clearance) so a blade's light never
        // sits inside the next blade.
        a += blade ? Math.max(1.02, tr.range(0.9, 2.2) * dense) : (wdtUsed + tr.range(0.6, 1.8)) * dense;
      }
    }
    return { specs, res };
  }

  // ---------------------------------------------------------------------------------------------
  // Street lamps (sodium) along the street.
  {
    const zP = HALF + 1.6;
    const offset = rng.range(0, 12);
    for (let x = layout.street.x0 + offset; x < layout.street.x1; x += 13) {
      const top = 6.8;
      // Keep alley mouths clear of poles.
      if (layout.alleys.some((a) => a.z1 >= HALF - 0.01 && x > a.x0 - 2.5 && x < a.x1 + 2.5)) continue;
      mb.beam([x, 0.12, zP], [x, top, zP], 0.14, 0.14, MAT.METAL);
      mb.beam([x, top, zP], [x, top + 0.3, zP + 1.6], 0.08, 0.08, MAT.METAL);
      mb.box(x - 0.25, top + 0.05, zP + 1.4, x + 0.25, top + 0.3, zP + 2.1, MAT.METAL);
      mb.box(x - 0.2, top, zP + 1.45, x + 0.2, top + 0.05, zP + 2.05, MAT.EMISSIVE_AMBER, { skip: ['py'] });
      cb.box(x - 0.1, 0, zP - 0.1, x + 0.1, top, zP + 0.1);
      lights.push({ pos: { x, y: top - 0.3, z: zP + 1.75 }, color: [1.0, 0.5, 0.16], intensity: 9, distance: 24, priority: Math.abs(x) < 20 ? 5 : 3, kind: 'sodium' });
    }
  }

  // Entry: a sodium lamp on the street face of a tower at the alley mouth (street faces carry no signs, so it
  // never clips one). (The lit shopfronts and their spill lights now come from the facade layout, below.)
  {
    const a = layout.alleys[layout.alleys.length > 1 ? 1 : 0];
    let lampDone = false;
    for (const side of [-1, 1]) {
      const wx = side < 0 ? a.x0 : a.x1;
      const walls = layout.towers
        .filter((t) => Math.abs((side < 0 ? t.rect.x1 : t.rect.x0) - wx) < 1.3 && t.rect.z1 >= a.z0 + 2 && t.rect.z0 < HALF)
        .sort((p, q) => q.rect.z1 - p.rect.z1);
      const wall = walls[0];
      if (!wall) continue;
      const px = side < 0 ? wall.rect.x1 : wall.rect.x0;
      const n = side < 0 ? 1 : -1;
      if (!lampDone && wall.rect.z1 >= HALF - 6) {
        const lz = wall.rect.z1;
        const lx = px - n * 0.6;
        mb.beam([lx, 4.4, lz], [lx, 4.6, lz + 0.9], 0.06, 0.06, MAT.METAL);
        mb.box(lx - 0.15, 4.45, lz + 0.7, lx + 0.15, 4.65, lz + 1.1, MAT.METAL);
        mb.box(lx - 0.12, 4.42, lz + 0.74, lx + 0.12, 4.45, lz + 1.06, MAT.EMISSIVE_AMBER, { skip: ['py'] });
        lights.push({ pos: { x: lx, y: 4.2, z: lz + 0.9 }, color: [1.0, 0.5, 0.16], intensity: 7, distance: 13, priority: 5, kind: 'sodium' });
        lampDone = true;
      }
    }
    if (!lampDone) {
      // No tower reaches the street at the mouth: a pole lamp on the near sidewalk beside the alley.
      const lx = a.x0 - 0.8;
      const lz = HALF + 0.6;
      mb.beam([lx, 0.12, lz], [lx, 4.6, lz], 0.1, 0.1, MAT.METAL);
      mb.box(lx - 0.15, 4.45, lz - 0.2, lx + 0.15, 4.65, lz + 0.2, MAT.METAL);
      mb.box(lx - 0.12, 4.42, lz - 0.16, lx + 0.12, 4.45, lz + 0.16, MAT.EMISSIVE_AMBER, { skip: ['py'] });
      cb.box(lx - 0.06, 0, lz - 0.06, lx + 0.06, 4.6, lz + 0.06);
      lights.push({ pos: { x: lx, y: 4.2, z: lz }, color: [1.0, 0.5, 0.16], intensity: 7, distance: 13, priority: 5, kind: 'sodium' });
    }
  }

  // Rooftop: one sign still flickering on the dead rooftop tower, on the side parapet facing outward
  // (seen from the bridge and as you walk out, not blocking the skyline view).
  {
    const r = R.rect;
    const y = R.height + R.parapet;
    const doorE = core.doorFace === 'E';
    const px = doorE ? r.x0 + 0.35 : r.x1 - 0.35;
    const z0 = r.z1 - 4.6;
    const z1 = r.z1 - 1.0;
    mb.beam([px, R.height, z0 + 0.3], [px, y + 2.8, z0 + 0.3], 0.1, 0.1, MAT.RUST);
    mb.beam([px, R.height, z1 - 0.3], [px, y + 2.8, z1 - 0.3], 0.1, 0.1, MAT.RUST);
    mb.box(px - 0.1, y + 1.2, z0, px + 0.1, y + 2.6, z1, MAT.METAL);
    const fx = doorE ? px - 0.112 : px + 0.1;
    mb.box(fx, y + 1.3, z0 + 0.15, fx + 0.012, y + 2.5, z0 + 2.0, MAT.EMISSIVE_MAGENTA, { skip: [doorE ? 'px' : 'nx'] });
    mb.box(doorE ? px + 0.1 : px - 0.112, y + 1.3, z0 + 0.15, (doorE ? px + 0.1 : px - 0.112) + 0.012, y + 2.5, z0 + 2.0, MAT.EMISSIVE_MAGENTA, { skip: [doorE ? 'nx' : 'px'] });
    // Two points along the 1.85 m panel so the props and deck around it take its colour.
    for (const zz of [z0 + 0.6, z0 + 1.6]) {
      lights.push({ pos: { x: px + (doorE ? 0.7 : -0.7), y: y + 1.9, z: zz }, color: [1.0, 0.2, 0.62], intensity: 6, distance: 10, priority: 4, kind: 'neon' });
    }
  }

  // Lights deep in the bridge gap (work lamp at the bottom, a bare bulb half way up) so the drop reads.
  {
    const g = layout.bridgeGap;
    const gx = (g.x0 + g.x1) / 2;
    mb.box(gx - 0.2, 3.0, g.z1 - 0.25, gx + 0.2, 3.25, g.z1, MAT.METAL);
    mb.box(gx - 0.15, 2.97, g.z1 - 0.22, gx + 0.15, 3.0, g.z1 - 0.03, MAT.EMISSIVE_AMBER, { skip: ['py'] });
    lights.push({ pos: { x: gx, y: 2.6, z: g.z1 - 0.6 }, color: [1.0, 0.5, 0.16], intensity: 9, distance: 9, priority: 4, kind: 'sodium' });
    // A green-white fluorescent tube at the far (courtyard) end of the gap, at ground level.
    const ex = core.doorFace === 'E' ? g.x1 - 0.4 : g.x0 + 0.4;
    mb.box(ex - 0.05, 2.4, g.z0 + 0.4, ex + 0.05, 2.46, g.z1 - 0.4, MAT.EMISSIVE_GREEN);
    lights.push({ pos: { x: ex, y: 2.2, z: (g.z0 + g.z1) / 2 }, color: [0.6, 1.0, 0.7], intensity: 6, distance: 12, priority: 4, kind: 'fluoro' });
    // Bare bulbs on wires at several heights, spread along the far part of the gap (the bridge sits at the
    // courtyard end and looks down the long run).
    const farSide = core.doorFace === 'E' ? -1 : 1;
    const xNear = farSide < 0 ? g.x1 : g.x0;
    const topY = layout.towers[layout.rooftopId].height - 5;
    for (let k = 0; k < 6; k++) {
      const yb = 4 + (k / 5) * (topY - 4) + rng.range(-1, 1);
      const bx = xNear + farSide * rng.range(rectW(g) * 0.3, rectW(g) - 0.4);
      const bz = g.z0 + rng.range(0.6, rectD(g) - 0.6);
      mb.beam([bx, yb + 0.6, g.z0], [bx, yb + 0.6, g.z1], 0.02, 0.02, MAT.METAL);
      mb.beam([bx, yb + 0.6, bz], [bx, yb + 0.35, bz], 0.01, 0.01, MAT.METAL);
      mb.box(bx - 0.06, yb + 0.2, bz - 0.06, bx + 0.06, yb + 0.35, bz + 0.06, MAT.EMISSIVE_WARM);
      lights.push({ pos: { x: bx, y: yb + 0.1, z: bz }, color: [1.0, 0.68, 0.42], intensity: 3.5, distance: 11, priority: 3, kind: 'tungsten' });
  }
  }
  // Squatters' lamps inside the collapsed tower's cross-section (warm points in the dark slabs).
  {
    const info = C.collapse!;
    const tr = new Rng(layout.seed, 5000);
    const W = info.face === 'W';
    // Floors stratified over the section (one lamp per sixth) so every seed shows lamps up its height; placed
    // near the cut so the pool lands on the slab edge seen from the catwalk; ~0.2 m shade so the bulb reads.
    const maxF = Math.max(1, Math.min(info.intactFloors - 1, 10));
    for (let i = 0; i < 6; i++) {
      const f = Math.min(maxF, 1 + Math.floor(((i + tr.range(0, 1)) / 6) * maxF));
      const l = info.loss[f];
      if (!Number.isFinite(l)) continue;
      const d = Math.min(rectW(C.rect) - 1, l + tr.range(0.3, 1.2));
      const x = W ? C.rect.x0 + d : C.rect.x1 - d;
      const z = tr.range(C.rect.z0 + 1.5, C.rect.z1 - 1.5);
      const y = f * FLOOR_H + 2.3;
      mb.beam([x, f * FLOOR_H + 2.7, z], [x, y + 0.15, z], 0.01, 0.01, MAT.METAL);
      mb.box(x - 0.1, y, z - 0.1, x + 0.1, y + 0.16, z + 0.1, MAT.EMISSIVE_WARM);
      lights.push({ pos: { x, y: y - 0.1, z }, color: [1.0, 0.66, 0.38], intensity: 6, distance: 5, priority: 3, kind: 'tungsten' });
    }
  }

  // Kitbash modules, clutter and cables from the facade layout (Phase 3).
  const dressStats = dress({ layout, circ, mb, cb, lights, faces: facadeFaces, signs: signPlan.res, clear: (x, y, z, d) => !nearRoute(x, y, z, d) });
  // Lit shopfronts near the route spill onto the street (D7: the lights sit at the generator's lit shop cells).
  shopLights(facadeFaces, circ, lights as never);

  // Hero lights for the collapse (see below).
  const heroLights: HeroLight[] = [];
  {
    // Salvage floodlights on tripods in front of the cross-section, aimed up at the slabs from close range:
    // the cones land on the section instead of spilling hard edges onto the neighbouring facades.
    const W = C.collapse!.face === 'W';
    const out = W ? -1 : 1; // from the face into the courtyard
    const faceX = W ? C.rect.x0 : C.rect.x1;
    const hTop = (C.collapse!.intactFloors + 1) * FLOOR_H;
    const tr = new Rng(layout.seed, 7000);
    const zs = [0.28, 0.72].map((f) => C.rect.z0 + rectD(C.rect) * f);
    zs.forEach((z, i) => {
      const sx = faceX + out * tr.range(2.6, 3.4);
      // Seat each foot on the rubble / pool floor / ledge, whichever is under it.
      const feet = [[0.5, 0], [-0.25, 0.43], [-0.25, -0.43]].map(([dx, dz]) => [sx + dx, groundAt(sx + dx, z + dz), z + dz] as V3);
      const top = Math.max(...feet.map((f) => f[1])) + 2.2;
      for (const f of feet) mb.beam(f, [sx, top, z], 0.04, 0.04, MAT.METAL);
      mb.box(sx - 0.22, top, z - 0.3, sx + 0.22, top + 0.4, z + 0.3, MAT.METAL);
      mb.box(W ? sx - 0.232 : sx + 0.22, top + 0.06, z - 0.24, W ? sx - 0.22 : sx + 0.232, top + 0.34, z + 0.24, MAT.EMISSIVE_WARM, { skip: [W ? 'px' : 'nx'] });
      const lp = { x: sx - out * 0.3, y: top + 0.2, z };
      const tY = Math.min(hTop - 2, 6 + i * 4 + tr.range(0, 3));
      const dist = dhypot(faceX - lp.x, tY - lp.y);
      heroLights.push({
        name: `collapse-${i}`,
        pos: lp,
        target: { x: faceX - out * 2.5, y: tY, z: z + (i === 0 ? -1 : 1) },
        color: [1.0, 0.8, 0.6],
        intensity: 2.5 * dist * dist,
        distance: hTop + 6,
        angle: 0.42,
        penumbra: 1.0,
      });
    });
  }

  return { lights, heroLights, water, facades: facadeFaces, facadeStats: facStats, dressStats };
}

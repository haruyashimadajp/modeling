// Stage 4 (PLAN §5.1, §5.2; owner decision D7): the facade layout. The generator owns it. Every tower wall is split
// into a grid of cells (bays x storeys) and each cell gets, in priority order:
//   1. a sign reservation (Phase 1 sign placement, planned before the walls): no window under a sign,
//   2. a window with its state (lit / dark / broken / boarded / shuttered / shop type) and its own size and style,
//   3. module slots (Phase 3 modules: AC units, cages, pipes ... are placed from the same cells), or
//   4. plain wall.
// The material reads the result per vertex (`fac`, `win`, `wab`, see MeshBuilder.cellQuad) and no longer invents
// windows from a hash, so geometry and shading can never disagree.
//
// The grid is deliberately irregular (the "modern block" look was the audit's main complaint): per-tower bay widths
// with wide living-room bays and narrow service bays mixed in, independent shopfront bays on the ground storey,
// extensions on top of some towers with lower storeys and their own bay rhythm and finish, mismatched window sizes
// and off-centre windows within a face. Windows within ~20 m of the walk route are real geometry (recessed opening,
// reveals, sill, glass plane at the back carrying the interior mapping); further away the flush cell is the LOD.

import { Rng, hash3f } from './rng';
import type { Circulation, Dir, Layout, Tower } from './types';
import { FLOOR_H, MAT } from './types';
import { OBJ, type MeshBuilder, type V3 } from './builder';
import { cantileverDepth } from './massing';
import { dhypot } from './dmath';

/** Window state (3 bits of the cell code). */
export const WS = { NONE: 0, LIT: 1, DARK: 2, BROKEN: 3, BOARDED: 4, SHUTTER: 5 } as const;
/** Shop type for ground-storey shopfronts (2 bits). */
export const SHOP = { NONE: 0, STORE: 1, DRINKS: 2, BAR: 3 } as const;
/** Window style (2 bits): standard casement, wide slider with a mullion, small high service window, shopfront. */
export const STYLE = { STD: 0, SLIDER: 1, SMALL: 2, SHOPFRONT: 3 } as const;
/** Cell code bit: the cell's window is real geometry (no flat procedural window or reveal on any of its quads). */
export const GEOM_BIT = 32;
/** Cell code bit: this quad is the glass plane of a real window (the whole quad is the opening). */
export const GLASS_BIT = 256;

/** Distance (m) from the walk route within which windows are real geometry. */
export const GEOM_RANGE = 20;

export interface Reservation {
  a0: number;
  a1: number;
  y0: number;
  y1: number;
}

export interface Cell {
  a0: number;
  a1: number;
  y0: number;
  y1: number;
  band: 'ground' | 'main' | 'ext';
  win: boolean;
  state: number;
  shop: number;
  style: number;
  seed: number;
  /** Window centre along the face (a coordinate), half width; sill and head above the storey floor (m). */
  cx: number;
  halfW: number;
  sill: number;
  head: number;
  geom: boolean;
  alive: number;
  /** Wall covered by a neighbouring tower or a cantilever: no window, no modules. */
  hidden: boolean;
  /** The cell's wall is visible (not hidden): modules may go on it. */
  open: boolean;
  /** Wall-mounted things placed on this cell (a, y rects): modules, pipes, boards, cages. */
  mods: Reservation[];
}

export interface FacadeFace {
  tower: Tower;
  dir: Dir;
  plane: number;
  a0: number;
  a1: number;
  y0: number;
  y1: number;
  /** Row boundaries (storey floors) inside [y0, y1]. */
  rows: number[];
  cells: Cell[];
  /** The face fronts open space (alley, market, courtyard, gap, street): shopfronts on the ground storey. */
  open: boolean;
}

export interface TowerPlan {
  bay: number;
  /** Storey boundaries from 0 to the roof (3 m storeys, lower storeys above `extY` on extended towers). */
  rows: number[];
  extY: number | null;
  extMat: number;
  mat: number;
}

/** u (to the right, seen from outside) = uSign * a. */
export function uSign(d: Dir): number {
  return d === 'E' || d === 'N' ? -1 : 1;
}
export function dirNormal(d: Dir): V3 {
  return d === 'E' ? [1, 0, 0] : d === 'W' ? [-1, 0, 0] : d === 'S' ? [0, 0, 1] : [0, 0, -1];
}
/** World point on face (dir, plane) at along-coordinate a, height y, offset d along the outward normal. */
export function facePoint(d: Dir, plane: number, a: number, y: number, off = 0): V3 {
  const n = dirNormal(d);
  return d === 'E' || d === 'W' ? [plane + n[0] * off, y, a] : [a, y, plane + n[2] * off];
}

export function planTower(layout: Layout, t: Tower): TowerPlan {
  const r = new Rng(layout.seed, 8100 + t.id);
  const fam = hash3f(layout.seed, t.id, 77);
  const mat = t.role === 'annex' || fam < 0.3 ? MAT.FACADE_PLASTER : fam < 0.55 ? MAT.FACADE_TILE : MAT.FACADE_CONCRETE;
  // Per-tower bay rhythm: 1.0 m (cheap walk-ups) to 1.6 m (older blocks).
  const bay = r.range(1.0, 1.6);
  const rows: number[] = [0];
  let extY: number | null = null;
  const top = t.tiers[t.tiers.length - 1];
  // Extensions: storeys added on top later, lower (2.45-2.8 m) and in another finish. Not on the stair tower (its
  // catwalk/bridge storeys are fixed), the collapse, annexes, or towers too short to have been extended.
  if (t.role !== 'stair' && t.role !== 'collapse' && t.role !== 'annex' && t.floors >= 6 && r.chance(0.6)) {
    let e = (t.floors - r.int(2, 4)) * FLOOR_H;
    e = Math.max(e, top.y0);
    for (const c of t.cantilevers) e = Math.max(e, c.y1);
    if (t.height - e >= 5) extY = e;
  }
  const solidTop = extY ?? t.height;
  for (let y = FLOOR_H; y < solidTop - 0.01; y += FLOOR_H) rows.push(y);
  if (extY !== null) {
    rows.push(extY);
    const n = Math.max(2, Math.round((t.height - extY) / r.range(2.45, 2.8)));
    for (let k = 1; k < n; k++) rows.push(extY + ((t.height - extY) * k) / n);
  }
  rows.push(t.height);
  const extMat = mat === MAT.FACADE_PLASTER ? (fam < 0.15 ? MAT.FACADE_TILE : MAT.FACADE_CONCRETE) : MAT.FACADE_PLASTER;
  return { bay, rows: [...new Set(rows.map((v) => Math.round(v * 1e4) / 1e4))].sort((p, q) => p - q), extY, extMat, mat };
}

/** Split [a0, a1] into bays: mostly `bay`, some double (living rooms), some narrow (stairs, bathrooms). */
function splitBays(a0: number, a1: number, bay: number, r: Rng, shop: boolean): number[] {
  const L = a1 - a0;
  if (L < 0.5) return [a0, a1];
  const ws: number[] = [];
  let sum = 0;
  while (sum < L - 0.3) {
    let w: number;
    if (shop) w = r.range(1.9, 3.2);
    else {
      const k = r.next();
      w = k < 0.14 ? bay * r.range(1.8, 2.2) : k < 0.24 ? r.range(0.6, 0.8) : bay * r.range(0.88, 1.12);
    }
    ws.push(w);
    sum += w;
  }
  // Scale to fit exactly; a last sliver merges into its neighbour.
  if (ws.length > 1 && (L - (sum - ws[ws.length - 1])) < 0.45) {
    const last = ws.pop()!;
    ws[ws.length - 1] += last;
    sum = ws.reduce((p, q) => p + q, 0);
  }
  const s = L / sum;
  const out = [a0];
  let a = a0;
  for (let i = 0; i < ws.length; i++) {
    a = i === ws.length - 1 ? a1 : a + ws[i] * s;
    out.push(a);
  }
  return out;
}

export interface FacadeContext {
  layout: Layout;
  circ: Circulation;
  aliveAt: (x: number, y: number, z: number) => number;
  /** Sign reservations per `${towerId}:${dir}`. */
  signs: Map<string, Reservation[]>;
  /** Is the face (dir, plane) at (a, y) covered by another tower (abutting wall)? */
  covered: (t: Tower, d: Dir, plane: number, a: number, y: number) => boolean;
}

export function routeDistance(circ: Circulation, x: number, y: number, z: number): number {
  const rt = circ.route;
  let best = Infinity;
  for (let i = 0; i + 1 < rt.length; i++) {
    const a = rt[i];
    const b = rt[i + 1];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const vz = b.z - a.z;
    const l2 = vx * vx + vy * vy + vz * vz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy + (z - a.z) * vz) / l2)) : 0;
    const d = dhypot(a.x + vx * t - x, a.y + vy * t - y, a.z + vz * t - z);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Lay out one wall (an axis-aligned box face) of tower t. `rowsAll` are the storey boundaries to use (the tower's
 * own, or plain 3 m storeys for cantilever boxes).
 */
export function layoutFace(
  ctx: FacadeContext, t: Tower, plan: TowerPlan, d: Dir, plane: number, a0: number, a1: number, y0: number, y1: number,
  rowsAll: number[], openAt: (a: number) => boolean, cantilever: boolean,
): FacadeFace {
  let open = false;
  const { layout } = ctx;
  const key = Math.round(plane * 10) * 7 + (d === 'E' ? 1 : d === 'W' ? 2 : d === 'S' ? 3 : 4);
  const rows = [y0, ...rowsAll.filter((y) => y > y0 + 1.2 && y < y1 - 1.2), y1];
  const signs = ctx.signs.get(`${t.id}:${d}`) ?? [];
  const cells: Cell[] = [];
  // Bay splits per band: the main storeys share one split (windows mostly stack, as in real walk-ups), the shop
  // storey and the extension have their own.
  const rMain = new Rng(layout.seed, 9000 + t.id * 64 + key);
  const mainBays = splitBays(a0, a1, plan.bay, rMain, false);
  const shopBays = splitBays(a0, a1, plan.bay, new Rng(layout.seed, 9100 + t.id * 64 + key), true);
  const extBays = splitBays(a0, a1, plan.bay * 0.9, new Rng(layout.seed, 9200 + t.id * 64 + key), false);
  for (let ri = 0; ri + 1 < rows.length; ri++) {
    const ry0 = rows[ri];
    const ry1 = rows[ri + 1];
    const ch = ry1 - ry0;
    const band: Cell['band'] = ry0 < 0.01 && !cantilever ? 'ground' : plan.extY !== null && ry0 >= plan.extY - 0.01 && !cantilever ? 'ext' : 'main';
    const anyOpen = band === 'ground' && (openAt(a0 + (a1 - a0) * 0.25) || openAt((a0 + a1) / 2) || openAt(a0 + (a1 - a0) * 0.75));
    const bays = band === 'ground' ? (anyOpen ? shopBays : mainBays) : band === 'ext' ? extBays : mainBays;
    const sc = ch / FLOOR_H; // window heights scale with the storey
    for (let bi = 0; bi + 1 < bays.length; bi++) {
      const ca0 = bays[bi];
      const ca1 = bays[bi + 1];
      const cw = ca1 - ca0;
      const am = (ca0 + ca1) / 2;
      const ym = (ry0 + ry1) / 2;
      const p = facePoint(d, plane, am, ym, 0.3);
      const alive = ctx.aliveAt(p[0], p[1], p[2]);
      const h = (k: number) => hash3f(layout.seed * 131 + t.id, Math.round(am * 100) * 31 + key, Math.round(ry0 * 100) * 17 + k);
      const seed = Math.floor(h(1) * 256);
      const hidden =
        ctx.covered(t, d, plane, am, ym) ||
        (!cantilever && cantileverDepth(t, d, am, ry0 + 0.1, ry1 - 0.1) > 0);
      const cell: Cell = {
        a0: ca0, a1: ca1, y0: ry0, y1: ry1, band, win: false, state: WS.NONE, shop: SHOP.NONE, style: STYLE.STD, seed,
        cx: am, halfW: 0, sill: 0, head: 0, geom: false, alive, hidden, open: !hidden, mods: [],
      };
      cells.push(cell);
      if (hidden || cw < 0.55 || ch < 2.0) continue;
      // Window size and style.
      const shopfront = band === 'ground' && openAt(am);
      if (shopfront) open = true;
      let style: number = STYLE.STD;
      let hw: number;
      let sill: number;
      let head: number;
      if (shopfront) {
        style = STYLE.SHOPFRONT;
        hw = cw / 2 - 0.14;
        sill = 0.06;
        head = Math.min(ch - 0.45, 2.45 + h(2) * 0.2);
      } else if (cw < 0.85) {
        if (h(3) < 0.35) continue; // narrow blind bay
        style = STYLE.SMALL;
        hw = Math.min(cw / 2 - 0.1, 0.2 + h(4) * 0.08);
        sill = (1.45 + h(5) * 0.15) * sc;
        head = Math.min(ch - 0.5, (2.05 + h(6) * 0.1) * sc);
      } else if (cw > plan.bay * 1.6) {
        style = STYLE.SLIDER;
        hw = cw / 2 - 0.2 - h(4) * 0.25;
        sill = (0.85 + h(5) * 0.15) * sc;
        head = Math.min(ch - 0.5, (2.15 + h(6) * 0.15) * sc);
      } else {
        // Blank bays: more where people have walled windows up.
        if (h(3) < 0.1 + (1 - alive) * 0.08) continue;
        style = h(7) < 0.18 ? STYLE.SMALL : STYLE.STD;
        hw = style === STYLE.SMALL ? 0.22 + h(4) * 0.08 : Math.min(cw / 2 - 0.14, 0.28 + h(4) * 0.24);
        sill = (style === STYLE.SMALL ? 1.4 + h(5) * 0.2 : 0.8 + h(5) * 0.22) * sc;
        head = Math.min(ch - 0.5, (2.1 + h(6) * 0.2) * sc);
      }
      // Off-centre within the bay (mismatched placement), never closer than 0.1 m to the bay edge.
      const slack = Math.max(0, cw / 2 - hw - 0.1);
      let cx = am + (h(8) - 0.5) * 2 * Math.min(slack, 0.15);
      // Sign reservations: the window must not overlap any sign footprint (with 0.12 m clearance) over its height.
      const wy0 = ry0 + sill;
      const wy1 = ry0 + head;
      const blocks = signs.filter((s) => s.y1 > wy0 - 0.12 && s.y0 < wy1 + 0.12 && s.a1 > ca0 && s.a0 < ca1);
      if (blocks.length) {
        // Largest free interval in the cell.
        let free: [number, number][] = [[ca0 + 0.1, ca1 - 0.1]];
        for (const s of blocks) {
          const next: [number, number][] = [];
          for (const [f0, f1] of free) {
            if (s.a1 + 0.12 <= f0 || s.a0 - 0.12 >= f1) next.push([f0, f1]);
            else {
              if (s.a0 - 0.12 > f0) next.push([f0, s.a0 - 0.12]);
              if (s.a1 + 0.12 < f1) next.push([s.a1 + 0.12, f1]);
            }
          }
          free = next;
        }
        free.sort((p, q) => q[1] - q[0] - (p[1] - p[0]));
        if (!free.length || free[0][1] - free[0][0] < 0.45) continue; // fully under a sign: plain wall
        const [f0, f1] = free[0];
        hw = Math.min(hw, (f1 - f0) / 2);
        cx = Math.min(f1 - hw, Math.max(f0 + hw, cx));
      }
      cell.win = true;
      cell.style = style;
      cell.cx = cx;
      cell.halfW = hw;
      cell.sill = sill;
      cell.head = head;
      // State.
      const r1 = h(9);
      const r2 = h(10);
      if (shopfront) {
        cell.shop = r2 < 0.42 ? SHOP.STORE : r2 < 0.7 ? SHOP.DRINKS : SHOP.BAR;
        cell.state = r1 < 0.3 + (1 - alive) * 0.4 ? WS.SHUTTER : r1 < 0.3 + (1 - alive) * 0.4 + 0.12 * (1 - alive) ? WS.DARK : WS.LIT;
      } else if (alive < 0.35 && r2 < 0.45) cell.state = WS.BROKEN;
      else if (alive < 0.5 && r2 > 0.45 && r2 < 0.62) cell.state = WS.BOARDED;
      else cell.state = r1 < 0.06 + alive * 0.45 ? WS.LIT : WS.DARK;
    }
  }
  return { tower: t, dir: d, plane, a0, a1, y0, y1, rows, cells, open };
}

/** Code (16 bits) the material decodes: state | shop << 3 | geom << 5 | style << 6 | glass << 8 | seed << 9. */
export function cellCode(c: Cell, glass: boolean): number {
  return c.state | (c.shop << 3) | (c.geom ? GEOM_BIT : 0) | (c.style << 6) | (glass ? GLASS_BIT : 0) | ((c.seed & 127) << 9);
}

/** The cell directly above (same face) containing a: its window centre, half width and sill, for rain streaks. */
function cellAbove(f: FacadeFace, c: Cell): Cell | null {
  const a = c.win ? c.cx : (c.a0 + c.a1) / 2;
  for (const o of f.cells) if (Math.abs(o.y0 - c.y1) < 1e-3 && o.a0 <= a && o.a1 > a) return o;
  return null;
}

/**
 * Emit a laid-out face. Cells are one quad each (flat LOD with the procedural window), or, for windows within
 * GEOM_RANGE of the route, a recessed opening: four wall pieces around it, reveals, a projecting sill and the
 * glass plane at the back (GEOM_BIT: the whole quad is glass, the shader draws the frame on its border).
 */
export function emitFace(mb: MeshBuilder, ctx: FacadeContext, f: FacadeFace, mat: (c: Cell) => number): { windows: number; geomWindows: number } {
  const us = uSign(f.dir);
  const n = dirNormal(f.dir);
  let windows = 0;
  let geomWindows = 0;
  for (const c of f.cells) {
    const cw = c.a1 - c.a0;
    const ch = c.y1 - c.y0;
    const m = mat(c);
    const ref = c.win ? c.cx : (c.a0 + c.a1) / 2;
    const above = cellAbove(f, c);
    const ab = above && above.win ? { hw: above.halfW, off: us * (above.cx - ref), sill: above.sill } : { hw: 0, off: 0, sill: 0 };
    // Facade attributes for a point (a, y) of this cell.
    const attr = (a: number, y: number): [number, number] => [us * (a - ref), y - c.y0];
    const cellAttr = (geomQuad: boolean) => ({
      cw, ch, win: [c.win ? c.halfW : 0, c.sill, c.head, cellCode(c, geomQuad)] as [number, number, number, number],
      wab: [ab.hw, ab.off, ab.sill] as [number, number, number],
    });
    /** A quad of this cell on the wall plane (offset off) spanning [qa0,qa1] x [qy0,qy1]. */
    const wallQuad = (qa0: number, qa1: number, qy0: number, qy1: number, ao = 1, geomQuad = false, off = 0) => {
      if (qa1 - qa0 < 1e-3 || qy1 - qy0 < 1e-3) return;
      const [l, r] = us > 0 ? [qa0, qa1] : [qa1, qa0];
      const pts: V3[] = [facePoint(f.dir, f.plane, l, qy0, off), facePoint(f.dir, f.plane, r, qy0, off), facePoint(f.dir, f.plane, r, qy1, off), facePoint(f.dir, f.plane, l, qy1, off)];
      const uv: [number, number][] = [attr(l, qy0), attr(r, qy0), attr(r, qy1), attr(l, qy1)];
      mb.cellQuad(pts, n, m, uv, cellAttr(geomQuad), ao);
    };
    const near = c.win && !c.hidden && routeDistance(ctx.circ, ...facePoint(f.dir, f.plane, c.cx, c.y0 + (c.sill + c.head) / 2, 0)) < GEOM_RANGE;
    if (c.win) windows++;
    if (!near) {
      wallQuad(c.a0, c.a1, c.y0, c.y1);
      continue;
    }
    c.geom = true;
    geomWindows++;
    const wa0 = c.cx - c.halfW;
    const wa1 = c.cx + c.halfW;
    const wy0 = c.y0 + c.sill;
    const wy1 = c.y0 + c.head;
    // Wall around the opening.
    wallQuad(c.a0, c.a1, c.y0, wy0);
    wallQuad(c.a0, c.a1, wy1, c.y1);
    wallQuad(c.a0, wa0, wy0, wy1);
    wallQuad(wa1, c.a1, wy0, wy1);
    // Reveals (layer-b AO: darker deeper in), and the glass plane at the back.
    const shop = c.style === STYLE.SHOPFRONT;
    const rd = recessDepth(c);
    const P = (a: number, y: number, off: number) => facePoint(f.dir, f.plane, a, y, off);
    const A = (a: number, y: number): [number, number] => attr(a, y);
    const ca = cellAttr(false);
    const quad = (p: V3[], uv: [number, number][], nn: V3, ao: number) => mb.cellQuad(p, nn, m, uv, ca, ao, true);
    const ua: V3 = f.dir === 'E' || f.dir === 'W' ? [0, 0, 1] : [1, 0, 0]; // +a direction
    quad([P(wa0, wy0, 0), P(wa1, wy0, 0), P(wa1, wy0, -rd), P(wa0, wy0, -rd)], [A(wa0, wy0), A(wa1, wy0), A(wa1, wy0), A(wa0, wy0)], [0, 1, 0], 0.7);
    quad([P(wa0, wy1, 0), P(wa1, wy1, 0), P(wa1, wy1, -rd), P(wa0, wy1, -rd)], [A(wa0, wy1), A(wa1, wy1), A(wa1, wy1), A(wa0, wy1)], [0, -1, 0], 0.55);
    quad([P(wa0, wy0, 0), P(wa0, wy1, 0), P(wa0, wy1, -rd), P(wa0, wy0, -rd)], [A(wa0, wy0), A(wa0, wy1), A(wa0, wy1), A(wa0, wy0)], ua, 0.6);
    quad([P(wa1, wy0, 0), P(wa1, wy1, 0), P(wa1, wy1, -rd), P(wa1, wy0, -rd)], [A(wa1, wy0), A(wa1, wy1), A(wa1, wy1), A(wa1, wy0)], [-ua[0], 0, -ua[2]], 0.6);
    wallQuad(wa0, wa1, wy0, wy1, 0.8, true, -rd);
    mb.obj(shop ? OBJ.SHOPFRONT : OBJ.WINDOW, P(c.cx, (wy0 + wy1) / 2, -rd * 0.5));
    // Projecting sill (not on shopfronts: a low threshold step instead).
    if (!shop) {
      const s0 = P(wa0 - 0.05, wy0 - 0.05, -rd);
      const s1 = P(wa1 + 0.05, wy0 + 0.005, 0.06);
      mb.box(Math.min(s0[0], s1[0]), Math.min(s0[1], s1[1]), Math.min(s0[2], s1[2]), Math.max(s0[0], s1[0]), Math.max(s0[1], s1[1]), Math.max(s0[2], s1[2]), MAT.SLAB, { skip: ['ny'] });
    }
  }
  return { windows, geomWindows };
}

/** Depth of a geometry window's recess (wall plane to glass), m. */
export function recessDepth(c: Cell): number {
  return c.style === STYLE.SHOPFRONT ? 0.28 : c.style === STYLE.SMALL ? 0.14 : 0.2;
}

/**
 * Lit shopfronts near the route spill light onto the street (one source inside each, 0.6 m behind the glass at
 * ceiling height, so N.L < 0 on the glass itself).
 */
export function shopLights(faces: FacadeFace[], circ: Circulation, out: { pos: { x: number; y: number; z: number }; color: [number, number, number]; intensity: number; distance: number; priority: number; kind: 'tungsten' }[]): void {
  for (const f of faces) {
    for (const c of f.cells) {
      if (c.style !== STYLE.SHOPFRONT || c.state !== WS.LIT) continue;
      const p = facePoint(f.dir, f.plane, c.cx, 2.3, -0.6);
      if (routeDistance(circ, p[0], p[1], p[2]) > 14) continue;
      const warm = c.shop !== SHOP.DRINKS;
      out.push({ pos: { x: p[0], y: p[1], z: p[2] }, color: warm ? [1.0, 0.72, 0.45] : [0.75, 0.9, 1.0], intensity: 1.6 + (c.halfW * 2) * 0.9, distance: 7, priority: 4, kind: 'tungsten' });
    }
  }
}

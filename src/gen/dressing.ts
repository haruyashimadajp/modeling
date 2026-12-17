// Stage 5-6 (PLAN §5.1, §5.2, §5.3): kitbash props, cables and ground clutter, placed from the facade layout (D7).
// Every wall module is fitted against its cell: never over a window, a sign reservation, a pipe or another module,
// so geometry and window states cannot contradict each other. Near the walk route the blank-wall rule (PLAN §3.4:
// no blank wall larger than ~2 m²) is enforced here: cells keep receiving modules until no empty disc of 2 m² is
// left (or nothing fits), and what remains is reported in the stats (test:gen fails on it).
//
// Layers: AC units, pipes, cages, awnings, laundry and boards go into the main chunks (visible from far); small
// modules (junction boxes, meters, vents, lamps), clutter and cables into the detail layer, which the renderer hides
// beyond a distance. Thin geometry (cables, bars, rails) never enters the AO-volume occluders.

import { OBJ, paperCode, type ColliderBuilder, type MeshBuilder, type Template, type V3 } from './builder';
import {
  GEOM_RANGE, STYLE, WS, dirNormal, facePoint, recessDepth, routeDistance, uSign,
  type Cell, type FacadeFace, type Reservation,
} from './facade';
import type { Circulation, Layout, Light, Rect } from './types';
import { MAT, rectContains } from './types';
import { Rng, hash3f } from './rng';
import { dcos, dsin, dhypot } from './dmath';
import { buildLibrary, type Library } from './modules';

export interface DressContext {
  layout: Layout;
  circ: Circulation;
  mb: MeshBuilder;
  cb: ColliderBuilder;
  lights: Light[];
  faces: FacadeFace[];
  /** Sign reservations per `${towerId}:${dir}`. */
  signs: Map<string, Reservation[]>;
  /** Is (x, y, z) at least d (horizontal) from the walk route, or well above / below it? */
  clear: (x: number, y: number, z: number, d: number) => boolean;
}

export interface DressStats {
  modules: number;
  pipes: number;
  cables: number;
  clutter: number;
  litter: number;
  /** Near-route cells that still hold an empty disc of ~2 m² after dressing. */
  blankCells: number;
  libraryVariants: number;
  libraryMs: number;
  /** Triangles added per section (pipes, modules, clutter, cables). */
  tris: Record<string, number>;
}

/** World axes of a face: U to the right (seen from outside), Y up, N out of the wall. */
function axes(f: FacadeFace): { U: V3; Y: V3; N: V3 } {
  const us = uSign(f.dir);
  const U: V3 = f.dir === 'E' || f.dir === 'W' ? [0, 0, us] : [us, 0, 0];
  return { U, Y: [0, 1, 0], N: dirNormal(f.dir) };
}

/** Footprint (a, y rect) of a wall template stamped at (a, y) on face f. */
function footprint(t: Template, f: FacadeFace, a: number, y: number, s = 1): Reservation {
  const us = uSign(f.dir);
  const [x0, y0, , x1, y1] = t.bounds;
  return us > 0 ? { a0: a + x0 * s, a1: a + x1 * s, y0: y + y0 * s, y1: y + y1 * s } : { a0: a - x1 * s, a1: a - x0 * s, y0: y + y0 * s, y1: y + y1 * s };
}

const hit = (r: Reservation, q: Reservation, m = 0) => r.a0 < q.a1 + m && r.a1 > q.a0 - m && r.y0 < q.y1 + m && r.y1 > q.y0 - m;

function rectDist(a: number, y: number, r: Reservation): number {
  const da = Math.max(r.a0 - a, 0, a - r.a1);
  const dy = Math.max(r.y0 - y, 0, y - r.y1);
  return dhypot(da, dy);
}

export function dress(ctx: DressContext): DressStats {
  const { layout, circ, mb, cb, faces } = ctx;
  const t0 = Date.now();
  const lib: Library = buildLibrary();
  const libraryMs = Date.now() - t0;
  const stats: DressStats = { modules: 0, pipes: 0, cables: 0, clutter: 0, litter: 0, blankCells: 0, libraryVariants: lib.variants, libraryMs, tris: {} };
  let tLast = mb.triCount();
  const lap = (k: string) => {
    const n = mb.triCount();
    stats.tris[k] = n - tLast;
    tLast = n;
  };
  let lampLights = 0;

  const signsOf = (f: FacadeFace) => (ctx.signs.get(`${f.tower.id}:${f.dir}`) ?? []).filter((s) => s.a1 > f.a0 - 0.5 && s.a0 < f.a1 + 0.5);
  const winRect = (c: Cell): Reservation | null => (c.win ? { a0: c.cx - c.halfW, a1: c.cx + c.halfW, y0: c.y0 + c.sill, y1: c.y0 + c.head } : null);

  /** Can footprint r go on cell c (inside it, clear of its window, mods, the face's signs)? */
  const fits = (f: FacadeFace, c: Cell, r: Reservation, signs: Reservation[], winMargin = 0.06): boolean => {
    if (r.a0 < c.a0 + 0.02 || r.a1 > c.a1 - 0.02 || r.y0 < c.y0 - 0.35 || r.y1 > c.y1 - 0.3) return false;
    const w = winRect(c);
    if (w && hit(r, w, winMargin)) return false;
    if (c.mods.some((m) => hit(r, m, 0.04))) return false;
    if (signs.some((s) => hit(r, s, 0.1))) return false;
    // Neighbouring cells' things may overhang the bay line (pipe bundles): check the row's other cells too.
    for (const o of f.cells) {
      if (o === c || o.y0 !== c.y0 || o.a1 < r.a0 - 0.5 || o.a0 > r.a1 + 0.5) continue;
      if (o.mods.some((m) => hit(r, m, 0.04))) return false;
      const ow = winRect(o);
      if (ow && hit(r, ow, winMargin)) return false;
    }
    return true;
  };
  const stampWall = (f: FacadeFace, t: Template, a: number, y: number, z = 0, tint = 0) => {
    const { U, Y, N } = axes(f);
    mb.stamp(t, facePoint(f.dir, f.plane, a, y, z), U, Y, N, 1, undefined, tint);
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Pipes: drain and supply runs down the bay lines (main layer). A run stops where a window, a sign, a hidden cell
  // or the face end is in the way, so a pipe never crosses a window.
  for (const f of faces) {
    const L = f.a1 - f.a0;
    if (L < 2.4) continue;
    const r = new Rng(layout.seed, 12000 + f.tower.id * 97 + Math.round(f.plane * 10) + (f.dir.charCodeAt(0) << 8));
    const signs = signsOf(f);
    const lines = [...new Set(f.cells.filter((c) => c.band === 'main').map((c) => Math.round(c.a0 * 1000) / 1000))].filter((a) => a > f.a0 + 0.3);
    lines.push(f.a0 + 0.14, f.a1 - 0.14); // corners
    const want = Math.min(lines.length, Math.max(1, Math.round(L / 5.5) + r.int(-1, 1)));
    const used: number[] = [];
    for (let k = 0; k < want; k++) {
      const ab = lines[r.int(0, lines.length - 1)];
      if (used.some((u) => Math.abs(u - ab) < 0.8)) continue;
      used.push(ab);
      const n = r.chance(0.35) ? r.int(2, 3) : 1;
      const rad = r.range(0.045, 0.075);
      const sp = rad * 2 + 0.05;
      const half = ((n - 1) * sp) / 2 + rad;
      const pmat = r.pick([MAT.METAL, MAT.RUST, MAT.PLASTER, MAT.CONCRETE_DARK]);
      // Valid rows top-down.
      const rows = [...new Set(f.cells.map((c) => c.y0))].sort((p, q) => q - p);
      let run: { y0: number; y1: number; cells: Cell[] } | null = null;
      const runs: { y0: number; y1: number; cells: Cell[] }[] = [];
      for (const ry of rows) {
        const rowCells = f.cells.filter((c) => c.y0 === ry && c.a1 > ab - half - 0.12 && c.a0 < ab + half + 0.12);
        const rr: Reservation = { a0: ab - half - 0.04, a1: ab + half + 0.04, y0: ry, y1: rowCells[0]?.y1 ?? ry };
        const ok = rowCells.length > 0 && rowCells.every((c) => !c.hidden && !(winRect(c) && hit(rr, winRect(c)!, 0.06)) && !c.mods.some((m) => hit(rr, m))) &&
          !signs.some((s) => hit(rr, s, 0.08)) && rr.a0 > f.a0 + 0.02 && rr.a1 < f.a1 - 0.02;
        if (ok) {
          if (run && Math.abs(run.y0 - rr.y1) < 1e-3) {
            run.y0 = rr.y0;
            run.cells.push(...rowCells);
          } else {
            run = { y0: rr.y0, y1: rr.y1, cells: [...rowCells] };
            runs.push(run);
          }
        } else run = null;
      }
      for (const ru of runs) {
        if (ru.y1 - ru.y0 < 5) continue;
        const yb = ru.y0 < 0.01 ? 0.25 : ru.y0 + 0.3;
        const yt = ru.y1 - 0.35;
        for (let i = 0; i < n; i++) {
          const a = ab - ((n - 1) * sp) / 2 + i * sp;
          const z = rad + 0.06;
          const p0 = facePoint(f.dir, f.plane, a, yb, z);
          const p1 = facePoint(f.dir, f.plane, a, yt, z);
          mb.cyl(p0, p1, rad * (1 - i * 0.15), 6, pmat, { caps: false });
          // Brackets every storey, a shoe at the bottom, a bend into the wall at the top.
          for (let y = yb + 1.2; y < yt; y += 3) mb.beam(facePoint(f.dir, f.plane, a, y, 0), facePoint(f.dir, f.plane, a, y, z + rad), 0.025, rad * 2.4, MAT.RUST);
          mb.cyl(p1, facePoint(f.dir, f.plane, a, yt + 0.12, 0), rad * (1 - i * 0.15), 6, pmat, { caps: false });
          if (ru.y0 < 0.01) mb.cyl(p0, facePoint(f.dir, f.plane, a, 0.08, z + 0.25), rad * (1 - i * 0.15), 6, pmat);
          mb.obj(OBJ.PIPE, p0, p1);
        }
        for (const c of ru.cells) c.mods.push({ a0: ab - half - 0.03, a1: ab + half + 0.03, y0: Math.max(c.y0, yb), y1: Math.min(c.y1, yt) });
        stats.pipes++;
      }
    }
  }

  lap('pipes');
  // ---------------------------------------------------------------------------------------------------------------
  // Per-cell modules.
  for (const f of faces) {
    const signs = signsOf(f);
    const { N } = axes(f);
    for (const c of f.cells) {
      if (c.hidden) continue;
      const am = (c.a0 + c.a1) / 2;
      const ym = (c.y0 + c.y1) / 2;
      const pc = facePoint(f.dir, f.plane, am, ym, 0.3);
      const dRoute = routeDistance(circ, pc[0], pc[1], pc[2]);
      const near = dRoute < GEOM_RANGE;
      const h = (k: number) => hash3f(layout.seed * 7 + f.tower.id, Math.round(am * 100) + (f.dir.charCodeAt(0) << 12), Math.round(c.y0 * 100) * 13 + k);
      const w = winRect(c);
      const P = (a: number, y: number, z = 0) => facePoint(f.dir, f.plane, a, y, z);

      // Boarded-up real windows: a corrugated sheet nailed over the opening, two battens.
      if (w && c.geom && c.state === WS.BOARDED) {
        const s0 = P(w.a0 - 0.07, w.y0 - 0.06, 0);
        const s1 = P(w.a1 + 0.07, w.y1 + 0.06, 0.025);
        mb.box(Math.min(s0[0], s1[0]), s0[1], Math.min(s0[2], s1[2]), Math.max(s0[0], s1[0]), s1[1], Math.max(s0[2], s1[2]), MAT.CORRUGATED);
        for (const y of [w.y0 + 0.25, w.y1 - 0.25]) mb.beam(P(w.a0 - 0.1, y, 0.04), P(w.a1 + 0.1, y + (h(1) - 0.5) * 0.1, 0.04), 0.03, 0.06, MAT.CORRUGATED);
        mb.obj(OBJ.BOARDS, P(c.cx, (w.y0 + w.y1) / 2, 0.03));
        c.mods.push({ a0: w.a0 - 0.1, a1: w.a1 + 0.1, y0: w.y0 - 0.06, y1: w.y1 + 0.06 });
      }

      // Shopfront kit: shutter housing, awning, a wall lamp on some lit shops.
      if (c.style === STYLE.SHOPFRONT && w) {
        const hb: Reservation = { a0: w.a0 - 0.05, a1: w.a1 + 0.05, y0: w.y1, y1: w.y1 + 0.32 };
        if (!signs.some((s) => hit(hb, s, 0.05))) {
          const b0 = P(hb.a0, hb.y0, 0);
          const b1 = P(hb.a1, hb.y1, 0.3);
          mb.box(Math.min(b0[0], b1[0]), b0[1], Math.min(b0[2], b1[2]), Math.max(b0[0], b1[0]), b1[1], Math.max(b0[2], b1[2]), MAT.METAL);
          mb.obj(OBJ.SHUTTER_BOX, P(c.cx, hb.y0 + 0.16, 0.15));
          c.mods.push(hb);
          // Awning above the housing: a sloped corrugated sheet on two brackets.
          const ay = hb.y1 + 0.32;
          const D = 0.9 + h(2) * 0.5;
          const aw: Reservation = { a0: c.a0 + 0.05, a1: c.a1 - 0.05, y0: ay - 0.55, y1: ay + 0.05 };
          if (h(3) < 0.6 && ay < c.y1 + 0.4 && !signs.some((s) => hit(aw, s, 0.15)) && ctx.clear(...P(c.cx, ay - 0.3, D), 0.0)) {
            const pa = P(c.cx, ay, 0);
            const pb = P(c.cx, ay - 0.28 - h(4) * 0.12, D);
            const along = c.a1 - c.a0 - 0.1;
            mb.beam(pa, pb, along, 0.03, MAT.CORRUGATED);
            for (const e of [aw.a0 + 0.1, aw.a1 - 0.1]) mb.beam(P(e, ay - 0.5, 0), P(e, ay - 0.18, D * 0.85), 0.04, 0.04, MAT.RUST);
            mb.obj(OBJ.AWNING, P(c.cx, ay - 0.15, D * 0.5));
            c.mods.push(aw);
          }
          if (c.state === WS.LIT && h(5) < 0.4 && lampLights < 60) {
            const la = c.cx + (h(6) < 0.5 ? -1 : 1) * (c.halfW + 0.02);
            const r = footprint(lib.wallLamp, f, la, hb.y0 - 0.1);
            if (fits(f, c, r, signs, -1)) {
              mb.detail(() => stampWall(f, lib.wallLamp, la, hb.y0 - 0.1));
              const lp = P(la, hb.y0 - 0.25, 0.42);
              ctx.lights.push({ pos: { x: lp[0], y: lp[1], z: lp[2] }, color: [1.0, 0.7, 0.42], intensity: 2.2, distance: 6, priority: 3, kind: 'tungsten' });
              lampLights++;
              mb.obj(OBJ.LAMP, lp);
              c.mods.push(r);
            }
          }
        }
      }

      // Window bars on ground-storey (and some first-storey) residential windows near the route.
      if (w && c.geom && c.style !== STYLE.SHOPFRONT && c.state !== WS.BOARDED && (c.band === 'ground' || (c.y0 < 7 && h(7) < 0.4))) {
        const nb = Math.max(3, Math.round((w.a1 - w.a0) / 0.15));
        mb.detail(() => {
          for (let k = 0; k <= nb; k++) {
            const a = w.a0 + ((w.a1 - w.a0) * k) / nb;
            mb.cyl(P(a, w.y0 - 0.03, 0.05), P(a, w.y1 + 0.03, 0.05), 0.008, 3, MAT.RUST, { caps: false });
          }
          for (const y of [w.y0 - 0.02, (w.y0 + w.y1) / 2, w.y1 + 0.02]) mb.cyl(P(w.a0 - 0.04, y, 0.05), P(w.a1 + 0.04, y, 0.05), 0.014, 4, MAT.RUST, { caps: false });
        });
        mb.obj(OBJ.BARS, P(c.cx, (w.y0 + w.y1) / 2, 0.05));
        c.mods.push({ a0: w.a0 - 0.05, a1: w.a1 + 0.05, y0: w.y0 - 0.04, y1: w.y1 + 0.04 });
      }

      // Balcony cages (window grilles built out from the wall), with things stored in them.
      let caged = false;
      if (w && c.geom && c.band !== 'ground' && (c.style === STYLE.STD || c.style === STYLE.SLIDER) && c.state !== WS.BOARDED && h(8) < 0.2) {
        const D = 0.42 + h(9) * 0.2;
        const cr: Reservation = { a0: w.a0 - 0.12, a1: w.a1 + 0.12, y0: w.y0 - 0.14, y1: w.y1 + 0.2 };
        if (cr.a0 > c.a0 && cr.a1 < c.a1 && cr.y1 < c.y1 - 0.28 && !signs.some((s) => hit(cr, s, 0.12)) && !c.mods.some((m) => hit(cr, m))) {
          caged = true;
          const yb = cr.y0;
          const yt = cr.y1 - 0.08;
          // Floor plate, frame, bars, sloped roof sheet.
          const f0 = P(cr.a0, yb - 0.03, 0);
          const f1 = P(cr.a1, yb, D);
          mb.box(Math.min(f0[0], f1[0]), f0[1], Math.min(f0[2], f1[2]), Math.max(f0[0], f1[0]), f1[1], Math.max(f0[2], f1[2]), MAT.METAL);
          for (const a of [cr.a0, cr.a1]) {
            mb.beam(P(a, yb, D), P(a, yt, D), 0.025, 0.025, MAT.RUST);
            mb.beam(P(a, yt, 0), P(a, yt, D), 0.025, 0.025, MAT.RUST);
          }
          mb.beam(P(cr.a0, yt, D), P(cr.a1, yt, D), 0.025, 0.025, MAT.RUST);
          mb.beam(P(cr.a0, yb + 0.9, D), P(cr.a1, yb + 0.9, D), 0.02, 0.02, MAT.RUST);
          const nf = Math.max(4, Math.round((cr.a1 - cr.a0) / 0.14));
          for (let k = 1; k < nf; k++) {
            const a = cr.a0 + ((cr.a1 - cr.a0) * k) / nf;
            mb.cyl(P(a, yb, D), P(a, yt, D), 0.007, 3, MAT.RUST, { caps: false });
          }
          const ns = Math.max(2, Math.round(D / 0.16));
          for (const a of [cr.a0, cr.a1])
            for (let k = 1; k < ns; k++) mb.cyl(P(a, yb, (D * k) / ns), P(a, yt, (D * k) / ns), 0.007, 3, MAT.RUST, { caps: false });
          mb.beam(P(c.cx, yt + 0.12, -0.02), P(c.cx, yt - 0.04, D + 0.1), cr.a1 - cr.a0 + 0.12, 0.025, MAT.CORRUGATED);
          // Stored things: a pot or a bucket, sometimes bottles, on the cage floor.
          const { U, Y } = axes(f);
          const ia = c.cx + (h(10) - 0.5) * (w.a1 - w.a0) * 0.6;
          const t = h(11) < 0.2 ? lib.pot : h(11) < 0.45 ? lib.bucket : h(11) < 0.75 ? lib.bag : lib.crate[1];
          mb.detail(() => mb.stamp(t, P(ia, yb, D * 0.5), U, Y, N, 0.8, undefined, Math.floor(h(12) * 8)));
          mb.obj(OBJ.CAGE, P(c.cx, (yb + yt) / 2, D));
          mb.obj(OBJ.PROP, P(ia, yb + 0.2, D * 0.5));
          c.mods.push(cr);
        }
      }

      // Laundry poles under a window: clothes hung along two poles sticking out of the wall.
      if (w && !caged && c.band === 'main' && c.state !== WS.BOARDED && c.state !== WS.BROKEN && c.alive > 0.25 && h(13) < 0.07 + (near ? 0.05 : 0)) {
        const y = w.y0 - 0.12;
        const L = 1.0 + h(14) * 0.4;
        const lr: Reservation = { a0: w.a0 - 0.05, a1: w.a1 + 0.05, y0: y - 0.9, y1: y + 0.03 };
        if (!signs.some((s) => hit(lr, s, 0.3)) && fits(f, c, lr, signs, -1) && ctx.clear(...P(c.cx, y - 0.8, L), 0.0)) {
          const { Y } = axes(f);
          for (const a of [w.a0 + 0.05, w.a1 - 0.05]) {
            mb.cyl(P(a, y, 0), P(a, y + 0.1, L), 0.015, 4, MAT.METAL);
            let z = 0.25;
            let k = 0;
            while (z < L - 0.2) {
              const gw = 0.25 + hash3f(k, Math.round(a * 100), 77) * 0.3;
              const gh = 0.35 + hash3f(k, Math.round(a * 100), 78) * 0.45;
              const yy = y + (z / L) * 0.1;
              const q0 = P(a, yy, z);
              const q1 = P(a, yy, Math.min(L - 0.05, z + gw));
              const q2: V3 = [q1[0] + Y[0] * -gh, q1[1] - gh, q1[2]];
              const q3: V3 = [q0[0], q0[1] - gh * (0.85 + 0.15 * hash3f(k, 3, Math.round(a * 100))), q0[2]];
              const nside: V3 = f.dir === 'E' || f.dir === 'W' ? [0, 0, 1] : [1, 0, 0];
              mb.rawQuad(q0, q3, q2, q1, nside, MAT.TARP);
              mb.rawQuad(q0, q1, q2, q3, [-nside[0], 0, -nside[2]], MAT.TARP);
              z += gw + 0.05;
              k++;
            }
          }
          mb.obj(OBJ.LAUNDRY, P(c.cx, y - 0.4, L * 0.6));
          c.mods.push(lr);
        }
      }

      // AC units: under the sill, beside the window, or mid-wall. Upper storeys only (they drip on the alley).
      if (c.band !== 'ground' && !caged && h(15) < (w ? 0.2 + c.alive * 0.25 : 0.3)) {
        const t = dRoute < 12 ? lib.ac[Math.floor(h(16) * lib.ac.length)] : lib.acLod;
        const cands: [number, number][] = [];
        if (w) {
          const yU = c.y0 + c.sill - 0.1 - t.bounds[4];
          cands.push([c.cx + (h(17) - 0.5) * 0.3, yU]);
          const side = c.cx + (h(18) < 0.5 ? -1 : 1) * (c.halfW + 0.65);
          cands.push([side, c.y0 + c.head - t.bounds[4] - 0.1]);
          cands.push([side, c.y0 + 1.0]);
        } else cands.push([am, c.y0 + 1.1], [am, c.y0 + 0.6]);
        for (const [a, y] of cands) {
          const r = footprint(t, f, a, y);
          if (!fits(f, c, r, signs)) continue;
          stampWall(f, t, a, y);
          mb.obj(OBJ.AC, P(a, y + 0.27, 0.2));
          c.mods.push(r);
          stats.modules++;
          break;
        }
      }

      // Small modules (detail layer). Near the route: fill every blank disc of ~2 m²; elsewhere sparse.
      const small = (k: number): { t: Template; kind: number; y: number } => {
        const g = c.band === 'ground';
        const u = h(20 + k);
        if (g && u < 0.35) return { t: lib.meters, kind: OBJ.METERS, y: c.y0 + 1.55 };
        if (u < 0.55) return { t: lib.junction[Math.floor(h(30 + k) * 2)], kind: OBJ.JUNCTION, y: c.y0 + (g ? 1.6 : 1.5) };
        if (u < 0.75) return { t: lib.vent[Math.floor(h(40 + k) * 2)], kind: OBJ.VENT, y: c.y0 + 2.2 };
        if (u < 0.88 && !g) return { t: lib.dish, kind: OBJ.DISH, y: c.y0 + 1.2 };
        return { t: lib.vent[1], kind: OBJ.VENT, y: c.y0 + 1.2 };
      };
      // Right beside the route at street level the wall is read at arm's length (PLAN §3.4: 30 objects within 5 m):
      // fill down to ~1 m² discs there.
      const dense = dRoute < 5 && c.band === 'ground';
      const tries = dense ? 7 : dRoute < 12 ? 4 : h(19) < 0.12 ? 1 : 0;
      const minBlank = dense ? 0.55 : 0.8;
      for (let k = 0; k < tries; k++) {
        const bp = dRoute < 12 ? blankPoint(f, c, signs) : { a: am, y: ym, d: 9 };
        if (!bp || bp.d < minBlank) break;
        const m = small(k);
        let placed = false;
        for (const [da, dy] of [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.4], [0, -0.4], [0.5, 0.3], [-0.5, -0.3]]) {
          const a = bp.a + da;
          const y = Math.max(c.y0 + 0.5, Math.min(c.y1 - 0.6, (dRoute < 12 ? bp.y : m.y) + dy));
          const r = footprint(m.t, f, a, y);
          if (!fits(f, c, r, signs)) continue;
          mb.detail(() => stampWall(f, m.t, a, y));
          mb.obj(m.kind, P(a, y, 0.1));
          c.mods.push(r);
          stats.modules++;
          placed = true;
          break;
        }
        if (!placed) {
          // Nothing fits at the blank point: a conduit run across the cell at that height (always fits a bay).
          const y = Math.max(c.y0 + 0.4, Math.min(c.y1 - 0.45, bp.y));
          const r: Reservation = { a0: c.a0 + 0.04, a1: c.a1 - 0.04, y0: y - 0.03, y1: y + 0.03 };
          if (c.mods.some((mm) => hit(r, mm)) || (w && hit(r, w, 0.05)) || signs.some((s) => hit(r, s, 0.05))) break;
          mb.detail(() => mb.beam(P(r.a0, y, 0.035), P(r.a1, y, 0.035), 0.035, 0.035, MAT.METAL));
          mb.obj(OBJ.CONDUIT, P(r.a0, y, 0.03), P(r.a1, y, 0.03));
          c.mods.push(r);
        }
      }
      // Posters and flyers (detail layer): overlapping clusters at eye height on street-level walls near the route,
      // and pasted over closed shutters. Every sheet is a readable object (PLAN §3.4).
      if (dRoute < 7 && c.band === 'ground') {
        const { U } = axes(f);
        const us = uSign(f.dir);
        const sheets = (ca: number, cy: number, z: number, n: number, k0: number, spreadA: number, spreadY: number) => {
          for (let k = 0; k < n; k++) {
            const q = (j: number) => h(k0 + k * 9 + j);
            const sz = q(0);
            const [pw, ph] = sz < 0.3 ? [0.21, 0.3] : sz < 0.5 ? [0.3, 0.42] : sz < 0.65 ? [0.15, 0.1] : sz < 0.85 ? [0.18, 0.5] : [0.42, 0.3];
            const da = (q(1) - 0.5) * spreadA;
            const dy = (q(2) - 0.5) * spreadY;
            const roll = (q(3) - 0.5) * 0.14;
            const cr = dcos(roll);
            const sr = dsin(roll);
            const R: V3 = [U[0] * cr, sr, U[2] * cr];
            const Up: V3 = [-U[0] * sr, cr, -U[2] * sr];
            const ctr = P(ca + us * da, cy + dy, z + 0.004 + k * 0.003);
            mb.detail(() => mb.paper(ctr, R, Up, N, pw, ph, paperCode(Math.floor(q(4) * 8), Math.floor(q(5) * 64))));
            mb.obj(OBJ.POSTER, ctr);
          }
        };
        if (w && c.style === STYLE.SHOPFRONT && c.state === WS.SHUTTER && h(60) < 0.8) {
          const sa = Math.max(0, (w.a1 - w.a0) - 0.7);
          sheets(c.cx, c.y0 + 1.45, c.geom ? -recessDepth(c) + 0.01 : 0, 2 + Math.floor(h(61) * 4), 100, sa, 0.5);
        }
        let clusters = (c.a1 - c.a0 > 2.2 ? 2 : 1) - (h(62) < 0.2 ? 1 : 0);
        for (let y = c.y0 + 1.25; y < c.y0 + 2.0 && clusters > 0; y += 0.35) {
          for (let a = c.a0 + 0.45; a < c.a1 - 0.45 && clusters > 0; a += 0.2) {
            const r: Reservation = { a0: a - 0.42, a1: a + 0.42, y0: y - 0.42, y1: y + 0.42 };
            if (!fits(f, c, r, signs, 0.04)) continue;
            sheets(a, y, 0, 2 + Math.floor(h(63 + clusters) * 4), 200 + clusters * 60, 0.45, 0.35);
            c.mods.push(r);
            clusters--;
          }
        }
      }

      if (dRoute < 6 && c.y0 < 12) {
        const bp = blankPoint(f, c, signs);
        if (bp && bp.d >= 0.8) stats.blankCells++;
      }
    }
  }

  lap('modules');
  // ---------------------------------------------------------------------------------------------------------------
  // Ground clutter along wall bases near the route (detail layer, with colliders that do not enter the AO volume).
  {
    const pool = layout.courtyard.pool;
    const items: [Template, number][] = [
      [lib.crate[0], 3], [lib.crate[1], 2], [lib.bin, 2], [lib.drum, 1], [lib.bucket, 2], [lib.bag, 2], [lib.gas, 1],
      [lib.bottles, 2], [lib.pot, 2], [lib.chair, 1], [lib.scooter, 0.4],
    ];
    const total = items.reduce((p, q) => p + q[1], 0);
    for (const f of faces) {
      for (const c of f.cells) {
        if (c.hidden || c.y0 > 0.01) continue;
        const am = (c.a0 + c.a1) / 2;
        const pc = facePoint(f.dir, f.plane, am, 0, 0.6);
        if (routeDistance(circ, pc[0], 0.8, pc[2]) > 16) continue;
        if (rectContains(layout.market, pc[0], pc[2], 0.3) || rectContains(pool, pc[0], pc[2], 0.6)) continue;
        const h = (k: number) => hash3f(layout.seed * 11 + f.tower.id, Math.round(am * 100) + (f.dir.charCodeAt(0) << 12), k);
        const n = h(1) < 0.3 ? 0 : h(2) < 0.5 ? 1 : h(3) < 0.7 ? 2 : 3;
        for (let k = 0; k < n; k++) {
          let u = h(10 + k) * total;
          let t = items[0][0];
          for (const [tt, wgt] of items) {
            if (u < wgt) {
              t = tt;
              break;
            }
            u -= wgt;
          }
          const [bx0, , bz0, bx1, by1, bz1] = t.bounds as number[];
          const rad = Math.max(bx1 - bx0, bz1 - bz0) / 2;
          const a = c.a0 + 0.3 + h(20 + k) * Math.max(0.01, c.a1 - c.a0 - 0.6);
          const off = rad + 0.08 + h(30 + k) * 0.25;
          const p = facePoint(f.dir, f.plane, a, 0, off);
          if (!ctx.clear(p[0], 0.5, p[2], 0.95 + rad)) continue;
          // Not in front of an open shop's doorway centre, not on the pool steps.
          if (c.style === STYLE.SHOPFRONT && c.state !== WS.SHUTTER && Math.abs(a - c.cx) < 0.5) continue;
          const { U, N } = axes(f);
          const yaw = (h(40 + k) - 0.5) * (t === lib.scooter ? 0.6 : 1.4);
          const cy = dcos(yaw);
          const sy = dsin(yaw);
          // Scooters park along the wall; everything else faces out.
          const ex: V3 = t === lib.scooter ? [N[0] * cy - U[0] * sy, 0, N[2] * cy - U[2] * sy] : [U[0] * cy + N[0] * sy, 0, U[2] * cy + N[2] * sy];
          const zA: V3 = [-ex[2], 0, ex[0]]; // ex x up: right-handed frame
          mb.detail(() => mb.stamp(t, p, ex, [0, 1, 0], zA, 1, undefined, Math.floor(h(50 + k) * 8)));
          const R = rad * 0.8;
          cb.invisible(() => cb.box(p[0] - R, 0, p[2] - R, p[0] + R, by1, p[2] + R));
          mb.obj(OBJ.CLUTTER, [p[0], by1 * 0.5, p[2]]);
          stats.clutter++;
        }
      }
    }
  }

  // Small litter along the wall bases near the route: cans, bottles, flattened cardboard, foam boxes (detail layer,
  // no collider; each one a readable object).
  {
    const pool = layout.courtyard.pool;
    for (const f of faces) {
      const { U, N } = axes(f);
      for (const c of f.cells) {
        if (c.hidden || c.band !== 'ground') continue;
        const am = (c.a0 + c.a1) / 2;
        const pc = facePoint(f.dir, f.plane, am, 0, 0.6);
        if (routeDistance(circ, pc[0], 0.8, pc[2]) > 8) continue;
        if (rectContains(pool, pc[0], pc[2], 0.6)) continue;
        const h = (k: number) => hash3f(layout.seed * 17 + f.tower.id, Math.round(am * 100) + (f.dir.charCodeAt(0) << 12), k);
        const n = 1 + Math.floor(h(1) * 4);
        for (let k = 0; k < n; k++) {
          const t = lib.litter[Math.floor(h(10 + k) * lib.litter.length)];
          const a = c.a0 + 0.15 + h(20 + k) * Math.max(0.01, c.a1 - c.a0 - 0.3);
          const off = 0.12 + h(30 + k) * h(31 + k) * 0.9;
          const p = facePoint(f.dir, f.plane, a, 0, off);
          if (rectContains(layout.market, p[0], p[2], -0.2)) continue;
          const yaw = h(40 + k) * 6.283;
          const cy = dcos(yaw);
          const sy = dsin(yaw);
          const ex: V3 = [U[0] * cy + N[0] * sy, 0, U[2] * cy + N[2] * sy];
          const zA: V3 = [-ex[2], 0, ex[0]];
          const tint = t === lib.litter[2] ? (h(50 + k) < 0.6 ? 4 : 0) : Math.floor(h(50 + k) * 8);
          mb.detail(() => mb.stamp(t, p, ex, [0, 1, 0], zA, 1, undefined, tint));
          mb.obj(OBJ.LITTER, [p[0], 0.05, p[2]]);
          stats.litter++;
        }
      }
    }
  }

  lap('clutter');
  stats.cables = cables(ctx, signsOf);
  lap('cables');
  return stats;

  /**
   * The emptiest point of a cell's wall: sample every 0.2 m, distance to the nearest feature (its window, modules,
   * signs, the slab lines, and the neighbouring cells' windows and modules). null if the cell is too small.
   */
  function blankPoint(f: FacadeFace, c: Cell, signs: Reservation[]): { a: number; y: number; d: number } | null {
    const feats: Reservation[] = [...signs.filter((s) => s.y1 > c.y0 - 1 && s.y0 < c.y1 + 1)];
    for (const o of f.cells) {
      if (o.a1 < c.a0 - 1 || o.a0 > c.a1 + 1 || o.y1 < c.y0 - 0.1 || o.y0 > c.y1 + 0.1) continue;
      const w = winRect(o);
      if (w) feats.push(w);
      feats.push(...o.mods);
    }
    let best: { a: number; y: number; d: number } | null = null;
    for (let y = c.y0 + 0.1; y < c.y1 - 0.05; y += 0.2) {
      for (let a = c.a0 + 0.1; a < c.a1 - 0.05; a += 0.2) {
        let d = Math.min(y - (c.y0 - 0.02), c.y1 - 0.27 - y);
        // Face ends (corners) bound the wall too.
        d = Math.min(d, a - f.a0 + 0.3, f.a1 - a + 0.3);
        for (const r of feats) d = Math.min(d, rectDist(a, y, r));
        if (!best || d > best.d) best = { a, y, d };
      }
    }
    return best;
  }
}

// -----------------------------------------------------------------------------------------------------------------
// Cables (PLAN §5.3): catenaries across alleys, the market, the courtyard and the gap between facing walls, bundles
// along walls under the slab lines, loose ends in dead zones, and a utility pole at the street with its web.
// Detail layer, 3-sided tubes, no collider, never an AO occluder.

function cables(ctx: DressContext, signsOf: (f: FacadeFace) => Reservation[]): number {
  const { layout, mb, faces } = ctx;
  const r = new Rng(layout.seed, 13000);
  let count = 0;
  const wire = (A: V3, B: V3, sag: number, rad: number, segs = 10) => {
    mb.detail(() => {
      let prev = A;
      for (let k = 1; k <= segs; k++) {
        const t = k / segs;
        const p: V3 = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t - sag * 4 * t * (1 - t), A[2] + (B[2] - A[2]) * t];
        mb.cyl(prev, p, rad, 3, MAT.CABLE, { caps: false });
        prev = p;
      }
    });
    count++;
  };
  /** Is (x, y, z) inside the walk route's head-room corridor (1.2 m either side, 0.6 m below to 2.5 m above)? */
  const rt = ctx.circ.route;
  const inCorridor = (x: number, y: number, z: number) => {
    for (let i = 0; i + 1 < rt.length; i++) {
      const a = rt[i];
      const b = rt[i + 1];
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const l2 = vx * vx + vz * vz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / l2)) : 0;
      if (dhypot(a.x + vx * t - x, a.z + vz * t - z) > 1.2) continue;
      const dy = y - (a.y + (b.y - a.y) * t);
      if (dy > -0.6 && dy < 2.5) return true;
    }
    return false;
  };
  /** Clear of the route corridor (head room) and of blade signs near either wall. */
  const pathOk = (A: V3, B: V3, sag: number, blades: { p: V3; q: V3 }[]) => {
    for (let k = 0; k <= 12; k++) {
      const t = k / 12;
      const x = A[0] + (B[0] - A[0]) * t;
      const y = A[1] + (B[1] - A[1]) * t - sag * 4 * t * (1 - t);
      const z = A[2] + (B[2] - A[2]) * t;
      if (inCorridor(x, y, z)) return false;
      for (const b of blades) if (x > b.p[0] - 0.15 && x < b.q[0] + 0.15 && y > b.p[1] - 0.15 && y < b.q[1] + 0.15 && z > b.p[2] - 0.15 && z < b.q[2] + 0.15) return false;
    }
    return true;
  };
  // Blade sign boxes (world AABBs) from the reservations: they project 0.15-1.3 m from the wall.
  const bladesOf = (f: FacadeFace): { p: V3; q: V3 }[] =>
    signsOf(f).filter((s) => s.a1 - s.a0 < 0.3).map((s) => {
      const p = facePoint(f.dir, f.plane, s.a0, s.y0, 0);
      const q = facePoint(f.dir, f.plane, s.a1, s.y1, 1.35);
      return { p: [Math.min(p[0], q[0]), p[1], Math.min(p[2], q[2])] as V3, q: [Math.max(p[0], q[0]), q[1], Math.max(p[2], q[2])] as V3 };
    });
  const freeAt = (f: FacadeFace, a: number, y: number) => {
    const c = f.cells.find((cc) => a >= cc.a0 && a < cc.a1 && y >= cc.y0 && y < cc.y1);
    if (!c || c.hidden) return false;
    const w = c.win ? { a0: c.cx - c.halfW, a1: c.cx + c.halfW, y0: c.y0 + c.sill, y1: c.y0 + c.head } : null;
    const pt = { a0: a, a1: a, y0: y, y1: y };
    if (w && hit(pt, w, 0.1)) return false;
    return !signsOf(f).some((s) => hit(pt, s, 0.25));
  };

  // Facing pairs across open space.
  const opens: Rect[] = [...layout.alleys, layout.market, layout.courtyard.rect, layout.bridgeGap];
  for (let i = 0; i < faces.length; i++) {
    const A = faces[i];
    for (let j = 0; j < faces.length; j++) {
      const B = faces[j];
      if (A.tower === B.tower) continue;
      const ok =
        (A.dir === 'E' && B.dir === 'W' && B.plane > A.plane + 1.5 && B.plane - A.plane < 26) ||
        (A.dir === 'S' && B.dir === 'N' && B.plane > A.plane + 1.5 && B.plane - A.plane < 26);
      if (!ok) continue;
      const lo = Math.max(A.a0, B.a0) + 0.3;
      const hi = Math.min(A.a1, B.a1) - 0.3;
      if (hi - lo < 0.8) continue;
      // Only across open space (the span's midpoint lies in an alley, the market, the courtyard or the gap).
      const mid = (A.plane + B.plane) / 2;
      const am = (lo + hi) / 2;
      const inOpen = opens.some((o) => (A.dir === 'E' ? rectContains(o, mid, am, 0.2) : rectContains(o, am, mid, 0.2)));
      if (!inOpen) continue;
      const gap = layout.bridgeGap;
      const isGap = A.dir === 'E' ? rectContains(gap, mid, am, 0.2) : rectContains(gap, am, mid, 0.2);
      const span = B.plane - A.plane;
      const yTop = Math.min(A.y1, B.y1, isGap ? 34 : 26) - 1;
      const yLo = Math.max(A.y0, B.y0) + 3.0;
      if (yTop < yLo + 0.5) continue;
      const blades = [...bladesOf(A), ...bladesOf(B)];
      /** A free anchor near (a, y) on face f: tries a few heights around it. */
      const anchor = (f: FacadeFace, a: number, y: number): number | null => {
        for (const dy of [0, 0.3, -0.3, 0.6, -0.6]) if (y + dy >= yLo && y + dy <= yTop && freeAt(f, a, y + dy)) return y + dy;
        return null;
      };
      // Height bands: a dense web just above head height, a middle layer, a sparse high layer up the canyon.
      const bands: [number, number][] = [[yLo, Math.min(yTop, yLo + 3.5)], [Math.min(yTop, yLo + 3.5), Math.min(yTop, yLo + 9)], [Math.min(yTop, yLo + 9), yTop]];
      let a = lo + r.range(0, 0.6);
      while (a < hi) {
        for (const [b0, b1] of bands) {
          if (b1 - b0 < 0.3 || (b0 > yLo + 8 && r.chance(0.5))) continue;
          const ya = anchor(A, a, r.range(b0, b1));
          const a1 = Math.max(lo, Math.min(hi, a + r.range(-2.5, 2.5)));
          if (ya === null) continue;
          const yb = anchor(B, a1, Math.max(b0, Math.min(b1, ya + r.range(-1.5, 1.5))));
          if (yb === null) continue;
          const y0 = ya;
          const y1 = yb;
          const pA = facePoint(A.dir, A.plane, a, y0, 0.05);
          const pB = facePoint(B.dir, B.plane, a1, y1, 0.05);
          const sag = span * r.range(0.03, 0.07) + r.range(0.08, 0.3);
          if (!pathOk(pA, pB, sag + 0.05, blades)) continue;
          const n = r.chance(0.45) ? r.int(2, 5) : 1;
          for (let k = 0; k < n; k++) {
            const o = k * 0.045;
            const qa: V3 = [pA[0], pA[1] - o, pA[2]];
            const qb: V3 = [pB[0], pB[1] - o * 1.3, pB[2]];
            wire(qa, qb, sag + k * 0.04, r.range(0.009, 0.016));
          }
          // Wall hardware at both ends: an insulator bracket.
          for (const [f, p] of [[A, pA], [B, pB]] as [FacadeFace, V3][]) {
            const n2 = dirNormal(f.dir);
            mb.detail(() => mb.beam([p[0] - n2[0] * 0.05, p[1] + 0.02, p[2] - n2[2] * 0.05], [p[0] + n2[0] * 0.06, p[1] + 0.02, p[2] + n2[2] * 0.06], 0.03, 0.05, MAT.METAL));
          }
          mb.obj(OBJ.CABLE, pA, pB);
        }
        a += r.range(0.35, 1.1);
      }
    }
  }

  // Bundles along walls just under the slab line (stapled to the wall, sagging between hooks), near the route.
  for (const f of faces) {
    const rows = [...new Set(f.cells.filter((c) => !c.hidden && c.band !== 'ground').map((c) => c.y0))].filter((y) => y < 13);
    for (const y0 of rows) {
      const cells = f.cells.filter((c) => c.y0 === y0 && !c.hidden);
      if (!cells.length) continue;
      const pm = facePoint(f.dir, f.plane, (f.a0 + f.a1) / 2, y0 + 2, 0.3);
      if (routeDistance(ctx.circ, pm[0], pm[1], pm[2]) > 14 || r.chance(0.35)) continue;
      const y = cells[0].y1 - 0.4;
      // Segments between obstacles (windows, modules reaching that height, signs).
      const blocks: [number, number][] = [];
      for (const c of cells) {
        const w = c.win ? { a0: c.cx - c.halfW, a1: c.cx + c.halfW, y0: c.y0 + c.sill, y1: c.y0 + c.head } : null;
        const band = { a0: c.a0, a1: c.a1, y0: y - 0.12, y1: y + 0.05 };
        if (w && hit(band, w, 0.03)) blocks.push([w.a0 - 0.05, w.a1 + 0.05]);
        for (const m of c.mods) if (hit(band, m)) blocks.push([m.a0 - 0.05, m.a1 + 0.05]);
      }
      for (const s of signsOf(f)) if (s.y0 < y + 0.2 && s.y1 > y - 0.3) blocks.push([s.a0 - 0.1, s.a1 + 0.1]);
      blocks.sort((p, q) => p[0] - q[0]);
      let a = f.a0 + 0.2;
      const ends: [number, number][] = [];
      for (const [b0, b1] of blocks) {
        if (b0 > a + 1.2) ends.push([a, b0]);
        a = Math.max(a, b1);
      }
      if (f.a1 - 0.2 > a + 1.2) ends.push([a, f.a1 - 0.2]);
      const n = r.int(1, 4);
      for (const [s0, s1] of ends) {
        let p = s0;
        while (p < s1 - 0.4) {
          const q = Math.min(s1, p + r.range(1.4, 3.2));
          for (let k = 0; k < n; k++) {
            const pA = facePoint(f.dir, f.plane, p, y - k * 0.035, 0.05 + k * 0.025);
            const pB = facePoint(f.dir, f.plane, q, y - k * 0.035, 0.05 + k * 0.025);
            wire(pA, pB, r.range(0.04, 0.16), 0.008 + k * 0.002, 6);
          }
          mb.detail(() => mb.beam(facePoint(f.dir, f.plane, q, y + 0.02, 0), facePoint(f.dir, f.plane, q, y + 0.02, 0.12), 0.02, 0.03, MAT.METAL));
          p = q;
        }
        mb.obj(OBJ.CABLE, facePoint(f.dir, f.plane, s0, y, 0.05), facePoint(f.dir, f.plane, s1, y, 0.05));
      }
      // Loose ends in dead zones: a wire hanging down from the bundle.
      if (cells[0].alive < 0.4 && r.chance(0.5)) {
        const a0 = r.range(f.a0 + 0.5, f.a1 - 0.5);
        const len = r.range(1.0, 2.6);
        const top = facePoint(f.dir, f.plane, a0, y, 0.06);
        const bot = facePoint(f.dir, f.plane, a0 + r.range(-0.4, 0.4), y - len, r.range(0.1, 0.5));
        if (!inCorridor(bot[0], bot[1], bot[2]) && !inCorridor(bot[0], bot[1] - 0.5, bot[2])) wire(top, bot, -0.1, 0.008, 4);
      }
    }
  }

  // Utility poles on the near sidewalk (one each side of the entry alley mouth when there is room), wired to the
  // street facades and to each other.
  {
    const zP = 24 + 0.55; // HALF + 0.55: on the sidewalk, between the curb and the street lamps
    const a = layout.alleys[layout.alleys.length > 1 ? 1 : 0];
    const xs = [a.x0 - r.range(2.5, 4.5), a.x1 + r.range(2.5, 4.5)];
    const tops: V3[] = [];
    for (const x of xs) {
      if (!ctx.clear(x, 0.5, zP, 0.9)) continue;
      const top = 8.4;
      mb.cyl([x, 0, zP], [x, top, zP], 0.13, 8, MAT.CONCRETE_DARK);
      ctx.cb.box(x - 0.13, 0, zP - 0.13, x + 0.13, top, zP + 0.13);
      for (const y of [top - 0.4, top - 1.2]) mb.beam([x - 1.1, y, zP], [x + 1.1, y, zP], 0.08, 0.1, MAT.RUST);
      // Transformer drum and a junction box.
      mb.cyl([x + 0.32, top - 2.6, zP], [x + 0.32, top - 1.7, zP], 0.26, 10, MAT.METAL);
      mb.box(x - 0.2, 2.2, zP + 0.13, x + 0.2, 2.8, zP + 0.3, MAT.METAL);
      mb.obj(OBJ.POLE, [x, 4, zP]);
      tops.push([x, top - 0.4, zP]);
      // Web to the street faces of the towers behind the sidewalk.
      for (let k = 0; k < 14; k++) {
        const tx = x + r.range(-9, 9);
        const ty = r.range(4.5, 10);
        const f = faces.find((ff) => ff.dir === 'S' && Math.abs(ff.plane - 24) < 1.3 && tx > ff.a0 + 0.3 && tx < ff.a1 - 0.3 && ty < ff.y1 - 1);
        if (!f || !freeAt(f, tx, ty)) continue;
        const pB = facePoint('S', f.plane, tx, ty, 0.05);
        const pA: V3 = [x + r.range(-1.0, 1.0), top - (k % 2 ? 0.4 : 1.2), zP];
        if (!pathOk(pA, pB, 0.3, bladesOf(f))) continue;
        wire(pA, pB, r.range(0.15, 0.5), r.range(0.009, 0.015));
        mb.obj(OBJ.CABLE, pA, pB);
      }
    }
    if (tops.length === 2) for (let k = 0; k < 4; k++) wire([tops[0][0] + 0.9 - k * 0.6, tops[0][1], zP], [tops[1][0] - 0.9 + k * 0.6, tops[1][1], zP], r.range(0.3, 0.7), 0.011);
  }
  return count;
}

// Geometry builders. MeshBuilder emits merged, chunked geometry (8 m cells keyed by primitive centroid)
// with a packed per-vertex attribute `surf` = [matId, ao, alive, variation] (unorm8x4).
// ColliderBuilder emits a triangle soup for the collision BVH. Both are plain arrays: worker friendly.

import type { ChunkData, Vec3 } from './types';
import { CHUNK, CHUNK_Y, MAT } from './types';

const FAR = 48;
import { dhypot, dsin, dcos } from './dmath';

export type V3 = [number, number, number];

class Acc {
  pos: number[] = [];
  nrm: number[] = [];
  surf: number[] = [];
  fac: number[] = [];
  win: number[] = [];
  wab: number[] = [];
  idx: number[] = [];
  cx: number;
  cy: number;
  cz: number;
  detail: boolean;
  constructor(cx: number, cy: number, cz: number, detail: boolean) {
    this.cx = cx;
    this.cy = cy;
    this.cz = cz;
    this.detail = detail;
  }
}

/** A module variant in local space (MeshBuilder.template), with its local AO baked per vertex (layer b). */
export interface Template {
  pos: Float32Array;
  nrm: Float32Array;
  mat: Uint8Array;
  ao: Float32Array;
  idx: Uint32Array;
  tris: number;
  /** Local bounds: x0, y0, z0, x1, y1, z1. */
  bounds: [number, number, number, number, number, number];
}

export interface FaceOpts {
  /** Max segment length along u / v (m). Larger faces are subdivided (for AO, chunking, later attributes). */
  segU?: number;
  segV?: number;
  /** Override the alive value (0..1) instead of sampling the zone function. */
  alive?: number;
}

/**
 * Per-cell facade attributes (D7, written by the facade generator, read by the material):
 *   fac = (x, v, cw, ch): metres from the window centre along the wall (to the right seen from outside) and above
 *         the storey floor; cell width and storey height (cw = 0: not a facade cell)
 *   win = (halfW, sill, head, code) and wab = (above window half width, its centre offset, its sill), metres.
 * win/wab are stored as unorm16 (mm; the offset biased by 32.768 m; the code is an integer < 65536).
 */
export interface CellAttr {
  cw: number;
  ch: number;
  win: [number, number, number, number];
  wab: [number, number, number];
}

const mm = (v: number) => Math.max(0, Math.min(65535, Math.round(v * 1000)));

/** Kinds of readable objects registered for the PLAN §3.4 detail-rule count (test:gen). */
export const OBJ = {
  WINDOW: 1, SHOPFRONT: 2, SIGN: 3, AC: 4, PIPE: 5, CONDUIT: 6, JUNCTION: 7, METERS: 8, VENT: 9, DISH: 10, LAMP: 11,
  CAGE: 12, LAUNDRY: 13, AWNING: 14, SHUTTER_BOX: 15, BOARDS: 16, BARS: 17, CABLE: 18, CLUTTER: 19, POLE: 20, PROP: 21,
  STALL: 22, RAIL: 23, RUBBLE: 24, FIXTURE: 25, POSTER: 26, LITTER: 27, TANK: 28, ANTENNA: 29, LADDER: 30, REBAR: 31,
  MAILBOX: 32, PLANT: 33, BIKE: 34, TARP: 35, BULBS: 36, GRATE: 37, HOSE: 38, FURNITURE: 39,
} as const;

/** Stamp code for printed paper (MAT.PAPER): tint 0-7 in bits 0-2, layout seed 0-63 in bits 3-8. */
export const paperCode = (tint: number, layout: number) => (tint & 7) | ((layout & 63) << 3);

export class MeshBuilder {
  private chunks = new Map<string, Acc>();
  quads = 0;
  /**
   * Readable objects (kind, ax, ay, az, bx, by, bz): a point (a = b) or a segment for linear things (pipes, cables,
   * conduits), so a long pipe counts once however close it runs. Generation stats only, not rendered.
   */
  objects: number[] = [];
  obj(kind: number, a: V3, b: V3 = a): void {
    this.objects.push(kind, a[0], a[1], a[2], b[0], b[1], b[2]);
  }

  readonly aliveAt: (x: number, y: number, z: number) => number;
  private single: boolean;
  /**
   * Geometry routing. 'detail' chunks hold small modules, clutter and cables: separate meshes that cast no shadow and
   * that the renderer hides beyond a distance (LOD / culling, PLAN §6), so the main chunks stay the culling unit.
   */
  layer: 'main' | 'detail' = 'main';
  constructor(aliveAt: (x: number, y: number, z: number) => number, opts: { single?: boolean } = {}) {
    this.aliveAt = aliveAt;
    this.single = opts.single ?? false;
  }

  /** Triangles emitted so far (all layers). */
  triCount(): number {
    let n = 0;
    for (const a of this.chunks.values()) n += a.idx.length / 3;
    return n;
  }

  /** Run fn with geometry routed to the detail layer. */
  detail(fn: () => void): void {
    const prev = this.layer;
    this.layer = 'detail';
    try {
      fn();
    } finally {
      this.layer = prev;
    }
  }

  private acc(x: number, y: number, z: number): Acc {
    // Everything well outside the footprint (outer ground) goes into one 'far' chunk.
    const far = this.single || Math.abs(x) > FAR || Math.abs(z) > FAR;
    const cx = far ? 99 : Math.floor(x / CHUNK);
    const cy = far ? 0 : Math.floor(y / CHUNK_Y);
    const cz = far ? 99 : Math.floor(z / CHUNK);
    const det = this.layer === 'detail' && !this.single;
    const key = (det ? 'd:' : '') + (far ? 'far' : `${cx},${cy},${cz}`);
    let a = this.chunks.get(key);
    if (!a) {
      a = new Acc(cx, cy, cz, det);
      this.chunks.set(key, a);
    }
    return a;
  }

  /** The geometry built so far as one template (for a MeshBuilder created with { single: true }). AO is filled later. */
  toTemplate(): Template {
    const a = [...this.chunks.values()][0];
    if (!a) return { pos: new Float32Array(0), nrm: new Float32Array(0), mat: new Uint8Array(0), ao: new Float32Array(0), idx: new Uint32Array(0), tris: 0, bounds: [0, 0, 0, 0, 0, 0] };
    const nv = a.pos.length / 3;
    const mat = new Uint8Array(nv);
    const b: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nv; i++) {
      mat[i] = a.surf[i * 4];
      for (let k = 0; k < 3; k++) {
        b[k] = Math.min(b[k], a.pos[i * 3 + k]);
        b[k + 3] = Math.max(b[k + 3], a.pos[i * 3 + k]);
      }
    }
    return { pos: new Float32Array(a.pos), nrm: new Float32Array(a.nrm), mat, ao: new Float32Array(nv).fill(1), idx: new Uint32Array(a.idx), tris: a.idx.length / 3, bounds: b };
  }

  /**
   * Stamp a template: local x, y, z map to the world axes ex, ey, ez (orthonormal, right-handed) at origin o. The
   * whole instance goes into the chunk of its origin, and carries the template's baked AO in surf.y.
   */
  stamp(t: Template, o: V3, ex: V3, ey: V3, ez: V3, s = 1, alive?: number, tint = 0): void {
    const a = this.acc(o[0], o[1], o[2]);
    const base = a.pos.length / 3;
    const al = Math.round((alive ?? this.aliveAt(o[0], o[1], o[2])) * 255);
    const nv = t.pos.length / 3;
    for (let i = 0; i < nv; i++) {
      const x = t.pos[i * 3] * s;
      const y = t.pos[i * 3 + 1] * s;
      const z = t.pos[i * 3 + 2] * s;
      a.pos.push(o[0] + ex[0] * x + ey[0] * y + ez[0] * z, o[1] + ex[1] * x + ey[1] * y + ez[1] * z, o[2] + ex[2] * x + ey[2] * y + ez[2] * z);
      const nx = t.nrm[i * 3];
      const ny = t.nrm[i * 3 + 1];
      const nz = t.nrm[i * 3 + 2];
      a.nrm.push(ex[0] * nx + ey[0] * ny + ez[0] * nz, ex[1] * nx + ey[1] * ny + ez[1] * nz, ex[2] * nx + ey[2] * ny + ez[2] * nz);
      a.surf.push(t.mat[i], Math.round(t.ao[i] * 255), al, 255);
      a.fac.push(0, 0, 0, 0);
      // Non-facade geometry: win.w carries a per-object tint index (plastic colours).
      a.win.push(0, 0, 0, tint);
      a.wab.push(0, 0, 0, 0);
    }
    for (let i = 0; i < t.idx.length; i++) a.idx.push(base + t.idx[i]);
    this.quads += t.idx.length / 6;
  }

  /** Raw quad, corners CCW seen from the normal side. */
  rawQuad(p0: V3, p1: V3, p2: V3, p3: V3, n: V3 | V3[], mat: number, alive?: number, cell?: { uv: [number, number][]; a: CellAttr }, ao = 1): void {
    const cx = (p0[0] + p1[0] + p2[0] + p3[0]) / 4;
    const cy = (p0[1] + p1[1] + p2[1] + p3[1]) / 4;
    const cz = (p0[2] + p1[2] + p2[2] + p3[2]) / 4;
    const a = this.acc(cx, cy, cz);
    const base = a.pos.length / 3;
    const ps = [p0, p1, p2, p3];
    for (let k = 0; k < 4; k++) {
      const p = ps[k];
      a.pos.push(p[0], p[1], p[2]);
      const nk = (Array.isArray(n[0]) ? (n as V3[])[k] : n) as V3;
      a.nrm.push(nk[0], nk[1], nk[2]);
      const al = alive ?? this.aliveAt(p[0], p[1], p[2]);
      // y: per-module local AO (PLAN §5.4 layer b, 255 = open; the legacy per-vertex bake overwrites it), w: sky
      a.surf.push(mat, Math.round(ao * 255), Math.round(al * 255), 255);
      if (cell) {
        a.fac.push(cell.uv[k][0], cell.uv[k][1], cell.a.cw, cell.a.ch);
        a.win.push(mm(cell.a.win[0]), mm(cell.a.win[1]), mm(cell.a.win[2]), cell.a.win[3]);
        a.wab.push(mm(cell.a.wab[0]), mm(cell.a.wab[1] + 32.768), mm(cell.a.wab[2]), 0);
      } else {
        a.fac.push(0, 0, 0, 0);
        a.win.push(0, 0, 0, 0);
        a.wab.push(0, 0, 0, 0);
      }
    }
    a.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    this.quads++;
  }

  /**
   * A printed paper sheet (poster, flyer, sticker): centre c, right/up unit axes R/Up in its plane, normal n, size
   * w x h (m). Poster-local uv (0-1) goes to fac.xy for the print layout (MAT.PAPER, uber.ts).
   */
  paper(c: V3, R: V3, Up: V3, n: V3, w: number, h: number, code: number, ao = 1): void {
    const P = (u: number, v: number): V3 => [c[0] + R[0] * u + Up[0] * v, c[1] + R[1] * u + Up[1] * v, c[2] + R[2] * u + Up[2] * v];
    const a: CellAttr = { cw: 0, ch: 0, win: [0, 0, 0, code], wab: [0, 0, 0] };
    this.cellQuad([P(-w / 2, -h / 2), P(w / 2, -h / 2), P(w / 2, h / 2), P(-w / 2, h / 2)], n, MAT.PAPER, [[0, 0], [1, 0], [1, 1], [0, 1]], a, ao, true);
  }

  /** Raw triangle (CCW seen from the normal side); non-facade. */
  rawTri(p0: V3, p1: V3, p2: V3, n: V3, mat: number, alive?: number): void {
    const a = this.acc((p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3);
    const base = a.pos.length / 3;
    for (const p of [p0, p1, p2]) {
      a.pos.push(p[0], p[1], p[2]);
      a.nrm.push(n[0], n[1], n[2]);
      a.surf.push(mat, 255, Math.round((alive ?? this.aliveAt(p[0], p[1], p[2])) * 255), 255);
      a.fac.push(0, 0, 0, 0);
      a.win.push(0, 0, 0, 0);
      a.wab.push(0, 0, 0, 0);
    }
    a.idx.push(base, base + 1, base + 2);
  }

  /**
   * Facade cell quad (D7). With `orient`, the corner order is flipped when it is not CCW seen from the normal side
   * (reveals are built from face coordinates whose handedness depends on the wall direction).
   */
  cellQuad(p: V3[], n: V3, mat: number, uv: [number, number][], a: CellAttr, ao = 1, orient = false): void {
    let q = p;
    let t = uv;
    if (orient) {
      const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
      const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
      const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      if (c[0] * n[0] + c[1] * n[1] + c[2] * n[2] < 0) {
        q = [p[0], p[3], p[2], p[1]];
        t = [uv[0], uv[3], uv[2], uv[1]];
      }
    }
    this.rawQuad(q[0], q[1], q[2], q[3], n, mat, undefined, { uv: t, a }, ao);
  }

  /** Face centred at c with half-axes u (length hu) and v (length hv); u x v must equal n. */
  face(c: V3, u: V3, v: V3, hu: number, hv: number, n: V3, mat: number, o: FaceOpts = {}): void {
    if (hu <= 1e-4 || hv <= 1e-4) return;
    const su = Math.max(1, Math.ceil((hu * 2) / (o.segU ?? 1e9) - 1e-6));
    const sv = Math.max(1, Math.ceil((hv * 2) / (o.segV ?? 1e9) - 1e-6));
    for (let j = 0; j < sv; j++) {
      const v0 = -hv + (2 * hv * j) / sv;
      const v1 = -hv + (2 * hv * (j + 1)) / sv;
      for (let i = 0; i < su; i++) {
        const u0 = -hu + (2 * hu * i) / su;
        const u1 = -hu + (2 * hu * (i + 1)) / su;
        const P = (uu: number, vv: number): V3 => [
          c[0] + u[0] * uu + v[0] * vv,
          c[1] + u[1] * uu + v[1] * vv,
          c[2] + u[2] * uu + v[2] * vv,
        ];
        this.rawQuad(P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1), n, mat, o.alive);
      }
    }
  }

  /** Axis-aligned box. skip: faces to omit, any of 'px','nx','py','ny','pz','nz'. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: number, o: FaceOpts & { skip?: string[]; matTop?: number } = {}): void {
    if (x1 - x0 <= 1e-4 || y1 - y0 <= 1e-4 || z1 - z0 <= 1e-4) return;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const cz = (z0 + z1) / 2;
    const hx = (x1 - x0) / 2;
    const hy = (y1 - y0) / 2;
    const hz = (z1 - z0) / 2;
    const s = o.skip ?? [];
    const wall = { segU: o.segU, segV: o.segV, alive: o.alive };
    const flat = { segU: o.segU, segV: o.segU, alive: o.alive };
    if (!s.includes('px')) this.face([x1, cy, cz], [0, 0, -1], [0, 1, 0], hz, hy, [1, 0, 0], mat, wall);
    if (!s.includes('nx')) this.face([x0, cy, cz], [0, 0, 1], [0, 1, 0], hz, hy, [-1, 0, 0], mat, wall);
    if (!s.includes('pz')) this.face([cx, cy, z1], [1, 0, 0], [0, 1, 0], hx, hy, [0, 0, 1], mat, wall);
    if (!s.includes('nz')) this.face([cx, cy, z0], [-1, 0, 0], [0, 1, 0], hx, hy, [0, 0, -1], mat, wall);
    if (!s.includes('py')) this.face([cx, y1, cz], [1, 0, 0], [0, 0, -1], hx, hz, [0, 1, 0], o.matTop ?? mat, flat);
    if (!s.includes('ny')) this.face([cx, y0, cz], [1, 0, 0], [0, 0, 1], hx, hz, [0, -1, 0], mat, flat);
  }

  /** Oriented box: centre c, orthonormal axes a (x), b (y), d (z) with half extents. */
  obox(c: V3, a: V3, b: V3, d: V3, ha: number, hb: number, hd: number, mat: number, alive?: number): void {
    const add = (s1: number, v1: V3, s2: number, v2: V3, s3: number, v3: V3): V3 => [
      c[0] + v1[0] * s1 + v2[0] * s2 + v3[0] * s3,
      c[1] + v1[1] * s1 + v2[1] * s2 + v3[1] * s3,
      c[2] + v1[2] * s1 + v2[2] * s2 + v3[2] * s3,
    ];
    const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
    const o = { alive };
    // +a, -a, +b, -b, +d, -d ; for each: centre, u, v with u x v = n
    this.face(add(ha, a, 0, b, 0, d), neg(d), b, hd, hb, a, mat, o);
    this.face(add(-ha, a, 0, b, 0, d), d, b, hd, hb, neg(a), mat, o);
    this.face(add(0, a, hb, b, 0, d), a, neg(d), ha, hd, b, mat, o);
    this.face(add(0, a, -hb, b, 0, d), a, d, ha, hd, neg(b), mat, o);
    this.face(add(0, a, 0, b, hd, d), a, b, ha, hb, d, mat, o);
    this.face(add(0, a, 0, b, -hd, d), neg(a), b, ha, hb, neg(d), mat, o);
  }

  /** Box spanning segment p->q with square-ish cross-section (w across, h up). For rails, struts, ramps. */
  beam(p: V3, q: V3, w: number, h: number, mat: number, up: V3 = [0, 1, 0], alive?: number): void {
    const f = frameAlong(p, q, up);
    if (!f) return;
    this.obox(f.c, f.side, f.up, f.dir, w / 2, h / 2, f.len / 2, mat, alive);
  }

  /**
   * Closed cylinder from p to q, radius r, `sides` segments, smooth side normals (tanks, pipes, drums). Uses only
   * dsin/dcos (dmath), so it stays deterministic.
   */
  cyl(p: V3, q: V3, r: number, sides: number, mat: number, o: { caps?: boolean; alive?: number } = {}): void {
    const f = frameAlong(p, q, Math.abs(q[1] - p[1]) > 0.9 * dhypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) ? [1, 0, 0] : [0, 1, 0]);
    if (!f) return;
    const ring: V3[] = [];
    for (let i = 0; i <= sides; i++) {
      const a = (2 * Math.PI * i) / sides;
      const ca = dcos(a);
      const sa = dsin(a);
      ring.push([f.side[0] * ca + f.up[0] * sa, f.side[1] * ca + f.up[1] * sa, f.side[2] * ca + f.up[2] * sa]);
    }
    const at = (c: V3, d: V3): V3 => [c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r];
    for (let i = 0; i < sides; i++) {
      const d0 = ring[i];
      const d1 = ring[i + 1];
      this.rawQuad(at(p, d0), at(p, d1), at(q, d1), at(q, d0), [d0, d1, d1, d0], mat, o.alive);
    }
    if (o.caps !== false) {
      // Caps as triangle fans (sides - 2 triangles each).
      const nd: V3 = [-f.dir[0], -f.dir[1], -f.dir[2]];
      for (let i = 1; i + 1 < sides; i++) {
        this.rawTri(at(p, ring[0]), at(p, ring[i + 1]), at(p, ring[i]), nd, mat, o.alive);
        this.rawTri(at(q, ring[0]), at(q, ring[i]), at(q, ring[i + 1]), f.dir, mat, o.alive);
      }
    }
  }

  finish(): ChunkData[] {
    const out: ChunkData[] = [];
    const keys = [...this.chunks.keys()].sort();
    for (const key of keys) {
      const a = this.chunks.get(key)!;
      out.push({
        key,
        cx: a.cx,
        cy: a.cy,
        cz: a.cz,
        detail: a.detail,
        position: new Float32Array(a.pos),
        normal: new Float32Array(a.nrm),
        surf: new Uint8Array(a.surf),
        fac: new Float32Array(a.fac),
        win: new Uint16Array(a.win),
        wab: new Uint16Array(a.wab),
        index: new Uint32Array(a.idx),
      });
    }
    return out;
  }
}

export function frameAlong(p: V3, q: V3, upHint: V3): { c: V3; dir: V3; side: V3; up: V3; len: number } | null {
  const dir: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const len = dhypot(dir[0], dir[1], dir[2]);
  if (len < 1e-5) return null;
  dir[0] /= len;
  dir[1] /= len;
  dir[2] /= len;
  let up = upHint;
  if (Math.abs(dir[0] * up[0] + dir[1] * up[1] + dir[2] * up[2]) > 0.98) up = [1, 0, 0];
  // side = up x dir ; up' = dir x side  -> (side, up', dir) right handed: side x up' = dir
  let side: V3 = [up[1] * dir[2] - up[2] * dir[1], up[2] * dir[0] - up[0] * dir[2], up[0] * dir[1] - up[1] * dir[0]];
  const sl = dhypot(side[0], side[1], side[2]);
  side = [side[0] / sl, side[1] / sl, side[2] / sl];
  const up2: V3 = [dir[1] * side[2] - dir[2] * side[1], dir[2] * side[0] - dir[0] * side[2], dir[0] * side[1] - dir[1] * side[0]];
  return { c: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2], dir, side, up: up2, len };
}

export class ColliderBuilder {
  tris: number[] = [];
  /** Visible occluders only (for the AO bake): invisible extensions, boundaries and see-through rails excluded. */
  occ: number[] = [];
  private hidden = false;

  /** Emit collision geometry that is not visible (never occludes AO). */
  invisible(fn: () => void): void {
    const prev = this.hidden;
    this.hidden = true;
    try {
      fn();
    } finally {
      this.hidden = prev;
    }
  }

  tri(a: V3, b: V3, c: V3): void {
    this.tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    if (!this.hidden) this.occ.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  }
  quad(p0: V3, p1: V3, p2: V3, p3: V3): void {
    this.tri(p0, p1, p2);
    this.tri(p0, p2, p3);
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    if (x1 - x0 <= 1e-4 || y1 - y0 <= 1e-4 || z1 - z0 <= 1e-4) return;
    const P = (x: number, y: number, z: number): V3 => [x, y, z];
    this.quad(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1));
    this.quad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0));
    this.quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1));
    this.quad(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0));
    this.quad(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0));
    this.quad(P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1));
  }
  obox(c: V3, a: V3, b: V3, d: V3, ha: number, hb: number, hd: number): void {
    const P = (sa: number, sb: number, sd: number): V3 => [
      c[0] + a[0] * sa * ha + b[0] * sb * hb + d[0] * sd * hd,
      c[1] + a[1] * sa * ha + b[1] * sb * hb + d[1] * sd * hd,
      c[2] + a[2] * sa * ha + b[2] * sb * hb + d[2] * sd * hd,
    ];
    const faces: [number, number, number][][] = [
      [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]],
      [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]],
      [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]],
      [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]],
      [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
      [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]],
    ];
    for (const f of faces) this.quad(P(...f[0]), P(...f[1]), P(...f[2]), P(...f[3]));
  }
  beam(p: V3, q: V3, w: number, h: number, up: V3 = [0, 1, 0]): void {
    const f = frameAlong(p, q, up);
    if (!f) return;
    this.obox(f.c, f.side, f.up, f.dir, w / 2, h / 2, f.len / 2);
  }
  finish(): Float32Array {
    return new Float32Array(this.tris);
  }
  finishOccluders(): Float32Array {
    return new Float32Array(this.occ);
  }
}

export function v3(p: Vec3): V3 {
  return [p.x, p.y, p.z];
}

// Generation pipeline (PLAN.md §5.1). Pure and deterministic: same seed -> same CityData (and hash).
// Runs in a Web Worker in the app and directly in Node for tests.

import type { CityData, Light } from './types';
import { generateLayout } from './layout';
import { generateMassing } from './massing';
import { generateCirculation } from './circulation';
import { generateViewpoints } from './landmarks';
import { makeAliveAt } from './zones';
import { MeshBuilder, ColliderBuilder } from './builder';
import { buildBlockout } from './blockout';
import { buildColliderBVH, bakeAO } from './ao';
import { checkRoute } from './colliders';
import { bakeAOVolume } from './aovolume';
import { generateBackdrop } from './backdrop';

export interface GenOptions {
  seed: number;
  backdropDensity: number;
  /** Per-vertex BVH AO bake (legacy; the AO volume replaces it). */
  ao: boolean;
  /** Coarse 3D AO / sky-visibility volume (PLAN §5.4 layer a). Default true. */
  aoVolume?: boolean;
}

export type Progress = (fraction: number, label: string) => void;

function fnv(h: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function generateCity(opts: GenOptions, progress: Progress = () => undefined): CityData {
  const t0 = Date.now();
  const timings: Record<string, number> = {};
  let tStage = t0;
  const lap = (name: string) => {
    const now = Date.now();
    timings[`ms_${name}`] = now - tStage;
    tStage = now;
  };
  progress(0.02, 'layout');
  const layout = generateLayout(opts.seed);
  lap('layout');
  progress(0.06, 'massing');
  generateMassing(layout);
  lap('massing');
  progress(0.1, 'circulation');
  const circulation = generateCirculation(layout);
  lap('circulation');
  const viewpoints = generateViewpoints(layout, circulation);
  progress(0.14, 'blockout geometry');
  const mb = new MeshBuilder(makeAliveAt(layout));
  const cb = new ColliderBuilder();
  const { lights, heroLights, water, facadeStats, dressStats } = buildBlockout(layout, circulation, mb, cb);
  const geomTris = facadeStats.tris;
  const chunks = mb.finish();
  const collider = cb.finish();
  const occluders = cb.finishOccluders();
  lap('geometry');
  progress(0.3, 'colliders');
  const bvh = buildColliderBVH(collider);
  const issues = checkRoute(circulation.route, bvh);
  lap('colliders');
  let aoVolume = null;
  if (opts.aoVolume !== false) {
    progress(0.35, 'ao volume');
    aoVolume = bakeAOVolume(occluders);
    lap('aovolume');
  }
  if (opts.ao) {
    progress(0.35, 'ambient occlusion');
    // AO is baked against visible occluders only (not invisible rail/parapet extensions or boundaries).
    bakeAO(chunks, buildColliderBVH(occluders), (f) => progress(0.35 + f * 0.55, 'ambient occlusion'));
    lap('ao');
  }
  progress(0.92, 'backdrop');
  const backdrop = generateBackdrop(layout, opts.backdropDensity);

  // Determinism hash over geometry, colliders and layout. The baked AO channel is hashed separately
  // (aoHash): ray/BVH edge cases differ by +-1 LSB between three-mesh-bvh's ESM build (browser worker) and its
  // CJS build (Node), so AO is not part of the structural determinism contract.
  let h = 0x811c9dc5;
  let hAo = 0x811c9dc5;
  if (aoVolume) hAo = fnv(hAo, aoVolume.data);
  // Positions quantised to 0.1 mm (see above).
  const q = (a: Float32Array, s: number) => {
    const o = new Int32Array(a.length);
    for (let i = 0; i < a.length; i++) o[i] = Math.round(a[i] * s);
    return new Uint8Array(o.buffer);
  };
  for (const c of chunks) {
    h = fnv(h, q(c.position, 1e4));
    // Normals quantised (see above).
    const qn = new Int16Array(c.normal.length);
    for (let i = 0; i < qn.length; i++) qn[i] = Math.round(c.normal[i] * 1000);
    h = fnv(h, new Uint8Array(qn.buffer));
    const noAo = c.surf.slice();
    const ao = new Uint8Array(noAo.length / 2);
    for (let i = 0; i < noAo.length / 4; i++) {
      ao[i * 2] = noAo[i * 4 + 1];
      ao[i * 2 + 1] = noAo[i * 4 + 3];
      noAo[i * 4 + 1] = 0;
      noAo[i * 4 + 3] = 0;
    }
    h = fnv(h, noAo);
    h = fnv(h, q(c.fac, 1e4));
    h = fnv(h, new Uint8Array(c.win.buffer));
    h = fnv(h, new Uint8Array(c.wab.buffer));
    hAo = fnv(hAo, ao);
    h = fnv(h, new Uint8Array(c.index.buffer));
  }
  h = fnv(h, q(collider, 1e4));
  h = fnv(h, new Uint8Array(new Float32Array(water).buffer));
  h = fnv(h, new Uint8Array(backdrop.boxes.buffer));
  // Belt and braces: src/gen uses dmath.ts (exact across engines) instead of Math.sin/cos/atan2/pow, and the
  // hash additionally rounds JSON floats to 1e-5 and quantises geometry, so a stray engine-dependent op can't
  // make the browser/Node check flaky.
  const round = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e5) / 1e5 : v);
  h = fnv(h, new TextEncoder().encode(JSON.stringify({ layout, circulation, viewpoints, lights, heroLights }, round)));

  let verts = 0;
  let tris = 0;
  let detailTris = 0;
  for (const c of chunks) {
    verts += c.position.length / 3;
    tris += c.index.length / 3;
    if (c.detail) detailTris += c.index.length / 3;
  }
  progress(1, 'done');
  return {
    seed: opts.seed,
    layout,
    circulation,
    viewpoints,
    chunks,
    water: new Float32Array(water),
    collider,
    lights: lights as Light[],
    heroLights,
    backdrop,
    aoVolume,
    objects: new Float32Array(mb.objects),
    stats: {
      towers: layout.towers.filter((t) => t.role !== 'annex').length,
      annexes: layout.towers.filter((t) => t.role === 'annex').length,
      chunks: chunks.length,
      vertices: verts,
      triangles: tris,
      detailTriangles: detailTris,
      windows: facadeStats.windows,
      geomWindows: facadeStats.geomWindows,
      modules: dressStats.modules,
      pipes: dressStats.pipes,
      cables: dressStats.cables,
      clutter: dressStats.clutter,
      blankCells: dressStats.blankCells,
      moduleVariants: dressStats.libraryVariants,
      ms_moduleLibrary: dressStats.libraryMs,
      objects: mb.objects.length / 7,
      ...Object.fromEntries(Object.entries(dressStats.tris).map(([k, v]) => [`tris_${k}`, v])),
      tris_facadeGeom: geomTris,
      colliderTriangles: collider.length / 9,
      lights: lights.length,
      routePoints: circulation.route.length,
      routeIssues: issues.length,
      ms_total: Date.now() - t0,
      ...timings,
    },
    hash: h.toString(16).padStart(8, '0'),
    aoHash: hAo.toString(16).padStart(8, '0'),
    routeIssues: issues,
  } as CityData;
}

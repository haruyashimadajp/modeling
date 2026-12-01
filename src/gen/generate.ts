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
import { generateBackdrop } from './backdrop';

export interface GenOptions {
  seed: number;
  backdropDensity: number;
  ao: boolean;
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
  const { lights, heroLights, water } = buildBlockout(layout, circulation, mb, cb);
  const chunks = mb.finish();
  const collider = cb.finish();
  const occluders = cb.finishOccluders();
  lap('geometry');
  progress(0.3, 'colliders');
  const bvh = buildColliderBVH(collider);
  const issues = checkRoute(circulation.route, bvh);
  lap('colliders');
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
  // Positions quantised to 0.1 mm: values derived from trig/hypot can differ in the last float64 ulp between
  // V8 builds, which occasionally flips a float32 rounding.
  const q = (a: Float32Array, s: number) => {
    const o = new Int32Array(a.length);
    for (let i = 0; i < a.length; i++) o[i] = Math.round(a[i] * s);
    return new Uint8Array(o.buffer);
  };
  for (const c of chunks) {
    h = fnv(h, q(c.position, 1e4));
    // Normals quantised (they come from hypot/trig, whose last ulp can differ between V8 builds).
    const qn = new Int16Array(c.normal.length);
    for (let i = 0; i < qn.length; i++) qn[i] = Math.round(c.normal[i] * 1000);
    h = fnv(h, new Uint8Array(qn.buffer));
    const noAo = c.surf.slice();
    const ao = new Uint8Array(noAo.length / 4);
    for (let i = 0; i < ao.length; i++) {
      ao[i] = noAo[i * 4 + 1];
      noAo[i * 4 + 1] = 0;
    }
    h = fnv(h, noAo);
    hAo = fnv(hAo, ao);
    h = fnv(h, new Uint8Array(c.index.buffer));
  }
  h = fnv(h, q(collider, 1e4));
  h = fnv(h, new Uint8Array(new Float32Array(water).buffer));
  h = fnv(h, new Uint8Array(backdrop.boxes.buffer));
  // Floats are rounded to 1e-5 before hashing: Math.atan2/hypot results can differ in the last ulp between
  // V8 builds (Node vs Chromium), which only affects viewpoint angles, never the city.
  const round = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e5) / 1e5 : v);
  h = fnv(h, new TextEncoder().encode(JSON.stringify({ layout, circulation, viewpoints, lights, heroLights }, round)));

  let verts = 0;
  let tris = 0;
  for (const c of chunks) {
    verts += c.position.length / 3;
    tris += c.index.length / 3;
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
    stats: {
      towers: layout.towers.filter((t) => t.role !== 'annex').length,
      annexes: layout.towers.filter((t) => t.role === 'annex').length,
      chunks: chunks.length,
      vertices: verts,
      triangles: tris,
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

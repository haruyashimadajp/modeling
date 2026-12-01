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
  lap('geometry');
  progress(0.3, 'colliders');
  const bvh = buildColliderBVH(collider);
  const issues = checkRoute(circulation.route, bvh);
  lap('colliders');
  if (opts.ao) {
    progress(0.35, 'ambient occlusion');
    bakeAO(chunks, bvh, (f) => progress(0.35 + f * 0.55, 'ambient occlusion'));
    lap('ao');
  }
  progress(0.92, 'backdrop');
  const backdrop = generateBackdrop(layout, opts.backdropDensity);

  // Determinism hash over geometry, colliders and layout.
  let h = 0x811c9dc5;
  for (const c of chunks) {
    h = fnv(h, new Uint8Array(c.position.buffer));
    h = fnv(h, c.surf);
    h = fnv(h, new Uint8Array(c.index.buffer));
  }
  h = fnv(h, new Uint8Array(collider.buffer));
  h = fnv(h, new Uint8Array(backdrop.boxes.buffer));
  h = fnv(h, new TextEncoder().encode(JSON.stringify({ layout, circulation, viewpoints, lights, heroLights })));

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
    routeIssues: issues,
  } as CityData;
}

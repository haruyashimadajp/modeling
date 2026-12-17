// Phase 1 blockout material: the seed of the Phase 2 uber material. One material for all city chunks;
// the per-vertex `surf` attribute (unorm8x4: matId, ao, alive, variation) drives a flat palette.
// Phase 2 replaces the palette lookups with baked texture arrays + triplanar mapping + weathering.

import * as THREE from 'three/webgpu';
import { attribute, uniformArray, vec3, float, mix, select, int } from 'three/tsl';
import { MAT, MAT_COUNT } from '../gen/types';

type RGB = [number, number, number];

// Linear albedo, roughness, emissive (HDR; emissive budget: faces 1-4x, hot cores <= 8x).
const ALBEDO: Record<number, RGB> = {
  [MAT.CONCRETE]: [0.3, 0.29, 0.27],
  [MAT.CONCRETE_DARK]: [0.19, 0.19, 0.19],
  [MAT.SLAB]: [0.34, 0.33, 0.31],
  [MAT.ASPHALT]: [0.055, 0.056, 0.06],
  [MAT.PAVING]: [0.12, 0.12, 0.12],
  [MAT.TILE]: [0.16, 0.22, 0.22],
  [MAT.METAL]: [0.2, 0.21, 0.22],
  [MAT.RUST]: [0.2, 0.09, 0.045],
  [MAT.CORRUGATED]: [0.26, 0.27, 0.27],
  [MAT.GLASS]: [0.03, 0.035, 0.04],
  [MAT.PLASTER]: [0.36, 0.34, 0.3],
  [MAT.RUBBLE]: [0.22, 0.21, 0.2],
  [MAT.TARP]: [0.1, 0.25, 0.45],
  [MAT.WATER_BED]: [0.06, 0.07, 0.07],
  [MAT.FACADE_CONCRETE]: [0.27, 0.26, 0.25],
  [MAT.FACADE_PLASTER]: [0.34, 0.31, 0.27],
  [MAT.FACADE_TILE]: [0.2, 0.26, 0.25],
  [MAT.PAINTED_WALL]: [0.3, 0.36, 0.3],
  [MAT.ROOF]: [0.12, 0.115, 0.11],
  [MAT.CABLE]: [0.02, 0.02, 0.022],
  [MAT.PLASTIC]: [0.3, 0.12, 0.08],
  [MAT.PAPER]: [0.5, 0.48, 0.42],
};
const ROUGH: Record<number, number> = {
  [MAT.ASPHALT]: 0.5,
  [MAT.PAVING]: 0.5,
  [MAT.TILE]: 0.35,
  [MAT.METAL]: 0.55,
  [MAT.GLASS]: 0.12,
  [MAT.TARP]: 0.6,
  [MAT.WATER_BED]: 0.3,
};
// Capped at ~2.5x so the blanks keep their hue through the tone mapper (Phase 4 SDF neon replaces them).
const EMISSIVE: Record<number, RGB> = {
  [MAT.EMISSIVE_GREEN]: [1.1, 2.6, 1.25],
  [MAT.EMISSIVE_WARM]: [2.5, 1.6, 0.8],
  [MAT.EMISSIVE_CYAN]: [0.35, 1.9, 2.5],
  [MAT.EMISSIVE_MAGENTA]: [2.5, 0.38, 1.3],
  [MAT.EMISSIVE_AMBER]: [2.6, 1.25, 0.28],
};

export function createBlockoutMaterial(): THREE.MeshStandardNodeMaterial {
  const albedo: THREE.Vector3[] = [];
  const emissive: THREE.Vector3[] = [];
  const rough: THREE.Vector3[] = [];
  for (let i = 0; i < MAT_COUNT; i++) {
    const a = ALBEDO[i] ?? [0.02, 0.02, 0.02];
    albedo.push(new THREE.Vector3(...a));
    emissive.push(new THREE.Vector3(...(EMISSIVE[i] ?? [0, 0, 0])));
    rough.push(new THREE.Vector3(ROUGH[i] ?? 0.88, 0, 0));
  }
  // TSL element nodes are loosely typed in @types/three; keep them as any.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const A: any = uniformArray(albedo, 'vec3');
  const E: any = uniformArray(emissive, 'vec3');
  const Rg: any = uniformArray(rough, 'vec3');

  const surf = attribute('surf', 'vec4');
  const id = int(surf.x.mul(255).add(0.5));
  const ao = surf.y;
  const alive = surf.z;
  const variation = surf.w;

  // Tarps: pick a colour per quad from a small palette (blue / red / green / orange).
  const tarp = select(
    variation.lessThan(0.3),
    vec3(0.06, 0.16, 0.38),
    select(variation.lessThan(0.55), vec3(0.4, 0.06, 0.05), select(variation.lessThan(0.8), vec3(0.1, 0.28, 0.12), vec3(0.5, 0.2, 0.04))),
  );
  const isTarp = id.equal(int(MAT.TARP));
  let base: any = select(isTarp, tarp, A.element(id));
  // Subtle per-quad value variation (+-4%: more reads as a checkerboard), dead zones greyer/greener,
  // inhabited zones warmer.
  base = base.mul(float(0.96).add(variation.mul(0.08)));
  base = base.mul(mix(vec3(0.82, 0.9, 0.84), vec3(1.04, 1.0, 0.95), alive));
  // Baked large-scale AO also darkens direct light a little (it only affects indirect light otherwise).
  const aoDirect = mix(float(1), ao, 0.55);

  const m = new THREE.MeshStandardNodeMaterial();
  m.colorNode = base.mul(aoDirect);
  m.roughnessNode = Rg.element(id).x;
  m.metalnessNode = float(0);
  m.aoNode = ao;
  m.emissiveNode = E.element(id);
  return m;
}

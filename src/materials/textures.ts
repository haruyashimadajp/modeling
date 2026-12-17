// Procedural material textures baked once at load with compute shaders (PLAN §5.4) into two texture arrays:
//   albedo array: rgb = sqrt(linear albedo) (gamma-2 encoding for 8-bit precision in the darks), a = roughness
//   detail array: rg = tangent-space normal xy (0.5 + 0.5 n), b = height, a = cavity (1 open .. 0 crevice)
// One layer per material family (LAYER below). Every pattern is exactly periodic on the unit tile (lattice
// noise hashed modulo its period), so the layers wrap seamlessly and integer-frequency octaves stay tileable.
// Pipeline, per layer: pass 1 writes albedo + a single-layer half-float height/cavity scratch; pass 2 derives
// normals from the scratch heights (wrapping finite differences) into the detail array. Mipmaps are generated on
// first use. Albedo is stored as sqrt (more precision in the darks); mips and blends average in that space, which
// darkens distant surfaces slightly (like sRGB-unaware filtering) — accepted.

import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL's TypeScript types are too narrow for generated shader code (swizzles on computed nodes etc.); shader
// modules treat TSL as untyped.
type N = any;
const {
  Fn, instanceIndex, uvec2, ivec2, vec2, vec3, vec4, float, int, uint, storageTexture, textureStore, textureLoad,
  hash, mix, smoothstep, fract, floor, abs, max, min, clamp, sin, cos, sqrt, normalize, select, mod,
} = TSL as any;

export const LAYER = {
  CONCRETE: 0,
  PLASTER: 1,
  ASPHALT: 2,
  PAVING: 3,
  MOSAIC: 4,
  PAINTED_METAL: 5,
  RUST: 6,
  CORRUGATED: 7,
  RUBBLE: 8,
  TARP: 9,
  /** Data layer, not a surface: r blotches, g vertical streak noise, b organic/moss patches, a puddle field. */
  MACRO: 10,
} as const;
export const LAYER_COUNT = 11;

export interface MaterialTextures {
  albedo: THREE.StorageArrayTexture;
  detail: THREE.StorageArrayTexture;
  size: number;
  bakeMs: number;
}

const TAU = 6.283185307179586;
/** Select in uniform flow (WGSL select()): plain select() compiles to if/else and regenerates shared operands
 *  (Worley results here) in every branch. See uber.ts pick(). */
const sel = (c: N, a: N, b: N): N => select(c, a, b).uniformFlow();

// ---------------------------------------------------------------------------------------------------------------
// Periodic noise (2D). p is in lattice units; `period` lattice cells span the tile.

const latticeHash = (ix: N, iy: N, seed: number): N =>
  hash(uint(int(ix)).mul(uint(73856093)).bitXor(uint(int(iy)).mul(uint(19349663))).bitXor(uint((Math.imul(seed, 83492791) + 1) >>> 0)));

/** Periodic gradient noise in [-1, 1]. */
function pnoise(p: N, period: number, seed: number): N {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)); // quintic fade
  const P = float(period);
  const x0 = mod(i.x, P);
  const y0 = mod(i.y, P);
  const x1 = mod(i.x.add(1), P);
  const y1 = mod(i.y.add(1), P);
  const g = (ix: N, iy: N, dx: N, dy: N) => {
    const a = latticeHash(ix, iy, seed).mul(TAU);
    return cos(a).mul(dx).add(sin(a).mul(dy));
  };
  const n00 = g(x0, y0, f.x, f.y);
  const n10 = g(x1, y0, f.x.sub(1), f.y);
  const n01 = g(x0, y1, f.x, f.y.sub(1));
  const n11 = g(x1, y1, f.x.sub(1), f.y.sub(1));
  return mix(mix(n00, n10, u.x), mix(n01, n11, u.x), u.y).mul(1.41);
}

/** Periodic fBm on the unit tile: base period cells, octaves doubling (tileable at every octave). Range ~[-1, 1]. */
function fbm(uv: N, period: number, octaves: number, seed: number, gain = 0.5): N {
  let sum: N = float(0);
  let amp = 1;
  let norm = 0;
  let per = period;
  for (let o = 0; o < octaves; o++) {
    sum = sum.add(pnoise(uv.mul(per), per, seed + o * 17).mul(amp));
    norm += amp;
    amp *= gain;
    per *= 2;
  }
  return sum.div(norm);
}

/** Anisotropic periodic noise (different periods in x and y), for streaks. */
function pnoise2(uv: N, px: number, py: number, seed: number): N {
  // Scale y into x's lattice so the same periodic noise can be used: sample on a px x py lattice.
  const i = floor(uv.mul(vec2(px, py)));
  const f = fract(uv.mul(vec2(px, py)));
  const u = f.mul(f).mul(f.mul(-2).add(3));
  const x0 = mod(i.x, float(px));
  const y0 = mod(i.y, float(py));
  const x1 = mod(i.x.add(1), float(px));
  const y1 = mod(i.y.add(1), float(py));
  const v = (ix: N, iy: N) => latticeHash(ix, iy, seed);
  return mix(mix(v(x0, y0), v(x1, y0), u.x), mix(v(x0, y1), v(x1, y1), u.x), u.y);
}

/** Periodic cellular noise: returns vec3(F1, F2, cell hash). */
function worley(uv: N, period: number, seed: number): N {
  const p = uv.mul(period);
  const i = floor(p);
  const f = fract(p);
  let f1: N = float(8);
  let f2: N = float(8);
  let id: N = float(0);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = mod(i.x.add(dx), float(period));
      const cy = mod(i.y.add(dy), float(period));
      const h1 = latticeHash(cx, cy, seed);
      const h2 = latticeHash(cx, cy, seed + 101);
      const pt = vec2(float(dx).add(h1.mul(0.8).add(0.1)), float(dy).add(h2.mul(0.8).add(0.1)));
      const d = pt.sub(f).length();
      const closer = d.lessThan(f1);
      f2 = sel(closer, f1, min(f2, d));
      id = sel(closer, h1, id);
      f1 = min(f1, d);
    }
  }
  return vec3(f1, f2, id);
}

/**
 * Crack network: borders of a domain-warped cellular pattern (F2 - F1), kept only inside sparse low-frequency
 * patches (`coverage` of the tile), tapering to nothing at the patch edges and broken by gaps. Unlike fbm
 * isolines this gives straight-ish segments that branch and end, instead of meanders and closed loops.
 * `width` is in cell units at full strength. Returns 0..1 (1 = crack centre).
 */
function cracks(uv: N, period: number, seed: number, width: number, coverage: number): N {
  const warp = vec2(fbm(uv, 4, 3, seed + 1), fbm(uv, 4, 3, seed + 2)).mul(0.45 / period);
  const w = worley(uv.add(warp), period, seed);
  const border = w.y.sub(w.x);
  const patchN = fbm(uv, 2, 3, seed + 4).mul(0.5).add(0.5);
  const mask = smoothstep(1 - coverage - 0.06, 1 - coverage + 0.1, patchN);
  const gaps = smoothstep(-0.25, 0.2, fbm(uv, period * 3, 2, seed + 5));
  const wd = max(mask.mul(gaps).mul(width), 1e-4);
  return smoothstep(wd, wd.mul(0.3), border).mul(smoothstep(0.02, 0.15, mask.mul(gaps)));
}

/** Distance (tile units) to the nearest grid line of an n x n grid. */
const gridDist = (t: N, n: number): N => abs(fract(t.mul(n).add(0.5)).sub(0.5)).div(n);

// ---------------------------------------------------------------------------------------------------------------
// Layer recipes: (uv on the unit tile) -> { albedo (linear), rough, height (0..1), cavity }

interface Surface {
  albedo: N;
  rough: N;
  height: N;
  cavity: N;
}

function concrete(uv: N): Surface {
  const mottle = fbm(uv, 3, 5, 1);
  const fine = fbm(uv, 24, 3, 2);
  const w = worley(uv, 40, 3);
  const pore = smoothstep(0.07, 0.015, w.x).mul(sel(w.z.greaterThan(0.7), float(1), float(0)));
  const crack = cracks(uv, 4, 4, 0.05, 0.28).mul(0.8);
  // Formwork: panel joints every 1/4 tile vertically, 1/2 horizontally; tie holes on a grid.
  const joint = max(smoothstep(0.004, 0.0015, gridDist(uv.y, 4)), smoothstep(0.004, 0.0015, gridDist(uv.x, 2)));
  const tie = smoothstep(0.012, 0.006, vec2(gridDist(uv.x, 4), gridDist(uv.y.add(0.125), 4)).length());
  const base = float(0.4).add(mottle.mul(0.08)).add(fine.mul(0.035));
  const dark = pore.mul(0.18).add(crack.mul(0.5)).add(joint.mul(0.3)).add(tie.mul(0.45));
  return {
    albedo: vec3(base).mul(vec3(1.0, 0.975, 0.94)).mul(float(1).sub(dark)),
    rough: float(0.9).sub(fine.mul(0.05)),
    height: clamp(float(0.55).add(fine.mul(0.12)).add(mottle.mul(0.08)).sub(pore.mul(0.15)).sub(crack.mul(0.15)).sub(joint.mul(0.3)).sub(tie.mul(0.4)), 0, 1),
    cavity: float(1).sub(max(max(pore.mul(0.7), crack), max(joint.mul(0.7), tie))),
  };
}

function plaster(uv: N): Surface {
  // Paint loss in sparse small patches (not continents), hairline cracks; height relief kept shallow so the
  // normal map doesn't outline every patch like a contour map.
  const flakeN = fbm(uv, 6, 5, 11).add(fbm(uv, 20, 2, 15).mul(0.25));
  const flake = smoothstep(0.43, 0.49, flakeN); // paint gone -> rough render underneath
  const fine = fbm(uv, 32, 3, 12);
  const crack = cracks(uv, 5, 13, 0.035, 0.22).mul(0.55);
  const paint = float(0.56).add(fbm(uv, 2, 3, 14).mul(0.05)).add(fine.mul(0.015));
  const under = float(0.43).add(fine.mul(0.05));
  return {
    albedo: vec3(mix(paint, under, flake)).mul(float(1).sub(crack.mul(0.45))),
    rough: mix(float(0.62), float(0.92), flake),
    height: clamp(float(0.6).sub(flake.mul(0.07)).add(fine.mul(0.05)).sub(crack.mul(0.05)), 0, 1),
    cavity: float(1).sub(max(crack, flake.mul(0.15))),
  };
}

function asphalt(uv: N): Surface {
  const w = worley(uv, 96, 21); // ~5 texels per stone at Low (512 px), so the bake doesn't alias
  const stone = smoothstep(0.42, 0.25, w.x).mul(sel(w.z.greaterThan(0.45), float(1), float(0)));
  const fine = fbm(uv, 48, 2, 22);
  const patch = smoothstep(0.15, 0.2, fbm(uv, 2, 3, 23)); // repair patches: blacker, smoother
  const crack = cracks(uv, 5, 24, 0.07, 0.3);
  const base = mix(float(0.075).add(fine.mul(0.015)), float(0.045), patch);
  return {
    albedo: vec3(base.add(stone.mul(w.z).mul(0.12))).mul(float(1).sub(crack.mul(0.5))),
    rough: mix(float(0.93), float(0.82), patch),
    height: clamp(float(0.45).add(stone.mul(0.1)).add(fine.mul(0.08)).sub(crack.mul(0.2)), 0, 1),
    cavity: float(1).sub(max(crack, smoothstep(0.25, 0.45, w.x).mul(0.3))),
  };
}

function paving(uv: N): Surface {
  // Granite setts in running bond: 6 x 8 per 2.4 m tile (40 x 30 cm), each with its own tone, worn crown and
  // roughness, chipped edges, silted joints ~1.5 cm, and the odd missing sett (a sunken, silt-filled hole).
  // (Phase 2 audit: 60 cm slabs at uniform roughness read as an interior lobby floor.)
  const nx = 6;
  const ny = 8;
  const row = floor(uv.y.mul(ny));
  const u = uv.x.mul(nx).add(mod(row, float(2)).mul(0.5));
  const cx = mod(floor(u), float(nx));
  const lx = fract(u);
  const ly = fract(uv.y.mul(ny));
  const h = latticeHash(cx, row, 31);
  const h2 = latticeHash(cx, row, 35);
  const jd = min(min(lx, float(1).sub(lx)).div(nx), min(ly, float(1).sub(ly)).div(ny)); // tile-uv units
  const wob = worley(uv, 24, 32).x.mul(0.006);
  const joint = smoothstep(0.0042, 0.0018, jd.sub(wob.mul(0.3)));
  const chip = smoothstep(0.012, 0.0, jd.sub(wob)).mul(sel(h2.greaterThan(0.5), float(0.7), float(0.25)));
  const missing = sel(h2.lessThan(0.035), float(1), float(0));
  const dome = float(1).sub(lx.sub(0.5).mul(lx.sub(0.5)).add(ly.sub(0.5).mul(ly.sub(0.5))).mul(2.2));
  const fine = fbm(uv, 32, 3, 33);
  const tone = float(0.2).add(h.mul(0.13)).add(fbm(uv, 4, 3, 34).mul(0.03)).add(fine.mul(0.03));
  const hue = mix(vec3(1.0, 0.97, 0.93), vec3(0.93, 0.96, 1.0), fract(h.mul(7.3)));
  const silt = vec3(0.07, 0.06, 0.05);
  const stone = vec3(tone).mul(hue);
  return {
    albedo: mix(mix(stone, silt, max(joint, chip.mul(0.6))), silt, missing),
    rough: mix(mix(float(0.68).add(h2.mul(0.24)).sub(dome.mul(0.08)), float(0.95), joint), float(0.97), missing),
    height: clamp(float(0.5).add(dome.mul(0.16)).add(fine.mul(0.05)).add(h.mul(0.05)).sub(joint.mul(0.45)).sub(chip.mul(0.2)).sub(missing.mul(0.35)), 0, 1),
    cavity: float(1).sub(max(max(joint, chip.mul(0.5)), missing.mul(0.8))),
  };
}

function mosaic(uv: N): Surface {
  const n = 48;
  const cell = floor(uv.mul(n));
  const h = latticeHash(cell.x, cell.y, 41);
  const h2 = latticeHash(cell.x, cell.y, 42);
  const jd = min(gridDist(uv.x, n), gridDist(uv.y, n)).mul(n); // 0..0.5 within a tile
  const grout = smoothstep(0.1, 0.06, jd);
  const missing = sel(h2.lessThan(0.025), float(1), float(0));
  const c1 = vec3(0.09, 0.28, 0.26);
  const c2 = vec3(0.36, 0.5, 0.44);
  const c3 = vec3(0.6, 0.6, 0.56);
  const c4 = vec3(0.07, 0.11, 0.24);
  const col = sel(h.lessThan(0.45), c1, sel(h.lessThan(0.75), c2, sel(h.lessThan(0.93), c3, c4)));
  const tile = col.mul(float(0.85).add(h2.mul(0.3)));
  const groutC = vec3(0.22, 0.22, 0.2).mul(float(1).add(fbm(uv, 8, 2, 43).mul(0.2)));
  const surf = mix(tile, groutC, grout);
  return {
    albedo: mix(surf, vec3(0.05), missing),
    rough: mix(mix(float(0.2).add(h2.mul(0.12)), float(0.9), grout), float(0.95), missing),
    height: clamp(float(0.7).sub(grout.mul(0.4)).sub(missing.mul(0.5)).add(smoothstep(0.5, 0.0, jd).mul(0.04)), 0, 1),
    cavity: float(1).sub(max(grout.mul(0.7), missing)),
  };
}

function paintedMetal(uv: N): Surface {
  // Chips: sparse ragged flakes (fine noise frays the edges) instead of round dots.
  const chipN = fbm(uv, 6, 5, 51).add(fbm(uv, 28, 2, 55).mul(0.18));
  const chip = smoothstep(0.43, 0.46, chipN);
  const rustN = fbm(uv, 10, 4, 52);
  const scratch = smoothstep(0.985, 0.998, float(1).sub(abs(pnoise2(uv, 2, 60, 53).mul(2).sub(1))));
  const rust = mix(vec3(0.24, 0.1, 0.04), vec3(0.1, 0.045, 0.03), rustN.mul(0.5).add(0.5));
  const paint = vec3(0.46).mul(float(0.92).add(fbm(uv, 3, 3, 54).mul(0.1)));
  return {
    albedo: mix(mix(paint, vec3(0.7), scratch.mul(0.4)), rust, chip),
    rough: mix(float(0.42), float(0.88), chip),
    height: clamp(float(0.6).sub(chip.mul(0.2)).add(rustN.mul(chip).mul(0.08)), 0, 1),
    cavity: float(1).sub(chip.mul(0.5)),
  };
}

function rust(uv: N): Surface {
  const a = fbm(uv, 4, 5, 61);
  const w = worley(uv, 30, 62);
  // Pits only in clusters (fbm mask), each a different size, so the sheet doesn't read as a cheese grater.
  const cluster = smoothstep(0.05, 0.35, fbm(uv, 3, 3, 63));
  const pit = smoothstep(w.z.mul(0.14).add(0.06), 0.02, w.x).mul(cluster).mul(0.7);
  // Vertical run-off: orange streaks (24 x 2 lattice -> long tracks down the tile; value noise in 0..1).
  const run = smoothstep(0.55, 0.85, pnoise2(uv, 24, 2, 64)).mul(0.6);
  const col = mix(vec3(0.3, 0.12, 0.04), vec3(0.11, 0.05, 0.03), a.mul(0.5).add(0.5));
  return {
    albedo: mix(col, vec3(0.42, 0.18, 0.05), run).mul(float(1).sub(pit.mul(0.45))),
    rough: float(0.9),
    height: clamp(float(0.55).add(a.mul(0.15)).sub(pit.mul(0.15)), 0, 1),
    cavity: float(1).sub(pit),
  };
}

function corrugated(uv: N): Surface {
  const ridges = 16;
  const ridge = sin(uv.x.mul(ridges * TAU)).mul(0.5).add(0.5);
  const streak = pnoise2(uv, 24, 2, 71);
  const rustAmt = smoothstep(0.55, 0.85, streak).mul(smoothstep(-0.2, 0.4, fbm(uv, 3, 3, 72)));
  const zinc = vec3(0.42, 0.43, 0.42).mul(float(0.9).add(fbm(uv, 6, 3, 73).mul(0.12)));
  return {
    albedo: mix(zinc, vec3(0.22, 0.09, 0.04), rustAmt),
    rough: mix(float(0.55), float(0.88), rustAmt),
    height: ridge,
    cavity: float(0.75).add(ridge.mul(0.25)),
  };
}

function rubble(uv: N): Surface {
  // Two chunk scales (big broken pieces + small debris between them), domed by F1 so each chunk is shaded as a
  // lump rather than outlined; mild border darkening; per-chunk material (grey concrete, pale fresh fracture,
  // brick red, dark) and the odd rust-stained rebar end.
  const big = worley(uv, 5, 81);
  const small = worley(uv, 17, 84);
  const useSmall = big.y.sub(big.x).lessThan(0.22); // the gaps between big chunks are filled with small debris
  const f1 = sel(useSmall, small.x, big.x);
  const edgeD = sel(useSmall, small.y.sub(small.x), big.y.sub(big.x).mul(1.0));
  const id = sel(useSmall, small.z, big.z);
  const edge = smoothstep(0.1, 0.0, edgeD);
  const fine = fbm(uv, 32, 3, 82);
  const kind = fract(id.mul(13.7));
  const col = sel(kind.lessThan(0.5), vec3(0.3, 0.29, 0.27), sel(kind.lessThan(0.7), vec3(0.46, 0.44, 0.4),
    sel(kind.lessThan(0.85), vec3(0.32, 0.15, 0.1), vec3(0.14, 0.135, 0.13))));
  const rebar = smoothstep(0.985, 0.995, latticeHash(floor(uv.x.mul(64)), floor(uv.y.mul(64)), 83));
  const dome = float(1).sub(f1.mul(sel(useSmall, float(1.1), float(0.8))));
  return {
    albedo: col.mul(float(0.85).add(id.mul(0.3)).add(fine.mul(0.08))).mul(float(1).sub(edge.mul(0.3))).add(vec3(0.12, 0.04, 0.0).mul(rebar)),
    rough: float(0.93),
    height: clamp(dome.mul(sel(useSmall, float(0.45), float(0.9))).add(fine.mul(0.05)), 0, 1),
    cavity: float(1).sub(edge.mul(0.6)),
  };
}

function tarp(uv: N): Surface {
  const weave = sin(uv.x.mul(240 * TAU)).mul(sin(uv.y.mul(240 * TAU))).mul(0.5).add(0.5);
  const crease = float(1).sub(abs(fbm(uv, 2, 4, 91)));
  const dirt = smoothstep(0.0, 0.5, fbm(uv, 2, 4, 92)).add(smoothstep(0.3, 0.6, fbm(uv, 4, 3, 93)).mul(0.5));
  return {
    albedo: vec3(0.62).mul(float(0.92).add(weave.mul(0.08))).mul(float(0.8).add(crease.mul(0.3))).mul(float(1).sub(clamp(dirt, 0, 1).mul(0.45))),
    rough: float(0.72),
    height: clamp(crease.mul(0.6).add(weave.mul(0.08)), 0, 1),
    cavity: float(0.8).add(crease.mul(0.2)),
  };
}

const RECIPES: ((uv: N) => Surface)[] = [concrete, plaster, asphalt, paving, mosaic, paintedMetal, rust, corrugated, rubble, tarp];

// ---------------------------------------------------------------------------------------------------------------

export async function bakeMaterialTextures(renderer: THREE.WebGPURenderer, size: number, anisotropy = 8): Promise<MaterialTextures> {
  const t0 = performance.now();
  const mk = (type: THREE.TextureDataType) => {
    const t = new THREE.StorageArrayTexture(size, size, LAYER_COUNT);
    t.type = type;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.mipmapsAutoUpdate = true;
    t.anisotropy = anisotropy;
    return t;
  };
  const albedo = mk(THREE.UnsignedByteType);
  const detail = mk(THREE.UnsignedByteType);
  // One single-layer half-float scratch (height, cavity), reused for every layer: pass 1 for layer L writes albedo
  // + scratch, pass 2 derives that layer's normals. (A full scratch array cost ~92 MB at 1024 px, ~369 MB at 2048.)
  const scratch = new THREE.StorageTexture(size, size);
  scratch.type = THREE.HalfFloatType;
  scratch.minFilter = scratch.magFilter = THREE.NearestFilter;
  scratch.generateMipmaps = false;

  const S = size;

  for (let L = 0; L < LAYER_COUNT; L++) {
    const fill = Fn(() => {
      const x = instanceIndex.mod(S);
      const y = instanceIndex.div(S);
      const uv = vec2(float(x).add(0.5), float(y).add(0.5)).div(S);
      const at = uvec2(x, y);
      if (L === LAYER.MACRO) {
        const blot = fbm(uv, 3, 5, 201).mul(0.5).add(0.5);
        const streak = pnoise2(uv, 32, 2, 202).mul(0.7).add(pnoise2(uv, 64, 4, 203).mul(0.3));
        const organic = smoothstep(0.45, 0.7, fbm(uv, 5, 5, 204).mul(0.5).add(0.5)).mul(float(1).sub(worley(uv, 12, 205).x.mul(0.6)));
        const puddle = fbm(uv, 4, 4, 206).mul(0.5).add(0.5);
        textureStore(storageTexture(albedo).depth(int(L)), at, vec4(blot, streak, organic, puddle)).toWriteOnly();
        textureStore(scratch, at, vec4(0.5, 1, 0, 0)).toWriteOnly();
        return;
      }
      const s = RECIPES[L](uv);
      textureStore(storageTexture(albedo).depth(int(L)), at, vec4(sqrt(clamp(s.albedo, 0, 1)), clamp(s.rough, 0.02, 1))).toWriteOnly();
      textureStore(scratch, at, vec4(s.height, s.cavity, 0, 0)).toWriteOnly();
    });
    // Normals from heights (wrapping central differences). Strength in normal units per height unit per texel.
    const normals = Fn(() => {
      const x = instanceIndex.mod(S);
      const y = instanceIndex.div(S);
      const ix = int(x);
      const iy = int(y);
      const ld = (dx: number, dy: number) => textureLoad(scratch, ivec2(mod(ix.add(dx + S), int(S)), mod(iy.add(dy + S), int(S)))).x;
      const c = textureLoad(scratch, ivec2(ix, iy));
      const strength = float(S / 512).mul(9.0);
      const dx = ld(1, 0).sub(ld(-1, 0)).mul(strength);
      const dy = ld(0, 1).sub(ld(0, -1)).mul(strength);
      const n = normalize(vec3(dx.negate(), dy.negate(), 1));
      textureStore(storageTexture(detail).depth(int(L)), uvec2(x, y), vec4(n.x.mul(0.5).add(0.5), n.y.mul(0.5).add(0.5), c.x, c.y)).toWriteOnly();
    });
    await renderer.computeAsync(fill().compute(S * S));
    await renderer.computeAsync(normals().compute(S * S));
  }
  // Wait for the GPU so the measured time is the real bake time.
  const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
  if (device) await device.queue.onSubmittedWorkDone();
  scratch.dispose();
  return { albedo, detail, size, bakeMs: Math.round(performance.now() - t0) };
}

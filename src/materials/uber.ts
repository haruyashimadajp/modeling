// The uber material (PLAN §5.4): one node material for all city geometry. The per-vertex `surf` attribute
// (matId, ao, alive, sky) selects a row of the material table, which picks a baked texture-array layer, tile size,
// tint and wetness response. Box (dominant-axis) mapping in world space: no UVs needed.
//
// Layers on top of the texture: anti-repetition (second rotated sample blended by a macro mask), weathering
// (AO grime, base-of-wall grime, rain streaks below slab edges, rust, moss in dead zones), wetness (darkening,
// roughness drop, puddles with animated ripple normals), and procedural windows with interior mapping on
// facade materials (rooms lit or dark by zone; curtains, blinds, silhouettes; broken/boarded in dead zones).

import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { MAT, MAT_COUNT } from '../gen/types';
import { LAYER, type MaterialTextures } from './textures';
import { sampleAO } from './ao';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;
const {
  Fn, attribute, uniformArray, texture, vec2, vec3, vec4, float, int, uint, hash, mix, smoothstep, fract,
  floor, abs, max, min, clamp, sin, dot, normalize, sqrt, cross, select, length, pow, exp, positionWorld, normalWorld,
  cameraPosition, cameraViewMatrix, If, mrt, output, bool, dFdx, dFdy,
} = TSL as any;
const TAU_ = 6.283185307179586;

/**
 * Minimum roughness for analytic (punctual) light speculars. The scene's point lights stand in for area sources
 * (sign faces, tubes, shop interiors) that are often hidden or off-surface; on glass (0.05) and puddles (0.025)
 * GGX turned each into a sourceless pinpoint. Mirror detail comes from SSR, the planar reflector and the env map,
 * which keep the material's real roughness. (A cheap stand-in for Karis' sphere-light lobe widening.)
 * direct() is a reduced copy of three r187's PhysicalLightingModel.direct (no sheen/clearcoat/iridescence/
 * anisotropy/retroreflection, which MeshStandardNodeMaterial never enables): re-check on a three upgrade.
 */
const DIRECT_MIN_ROUGHNESS = 0.35;

class CityLightingModel extends (THREE as any).PhysicalLightingModel {
  direct({ lightDirection, lightColor, reflectedLight }: N): void {
    const { normalView, positionViewDirection, specularColor, specularColorBlended, specularF90, diffuseContribution, roughness, BRDF_GGX, BRDF_Lambert, F_Schlick } = TSL as any;
    const dotNL: N = normalView.dot(lightDirection).clamp();
    const irradiance: N = dotNL.mul(lightColor);
    const halfDir: N = lightDirection.add(positionViewDirection).normalize();
    const dotVH: N = positionViewDirection.dot(halfDir).clamp();
    const F: N = F_Schlick({ f0: specularColor, f90: specularF90, dotVH });
    const spec: N = BRDF_GGX({ lightDirection, f0: specularColorBlended, f90: specularF90, roughness: roughness.max(DIRECT_MIN_ROUGHNESS), f: null, USE_IRIDESCENCE: false, USE_ANISOTROPY: false });
    reflectedLight.directDiffuse.addAssign(irradiance.mul(BRDF_Lambert({ diffuseColor: diffuseContribution })).mul(F.oneMinus()));
    reflectedLight.directSpecular.addAssign(irradiance.mul(spec).mul((this as any).multiScatteringCompensation));
  }
}

interface Row {
  layer: number;
  tile: number; // m per texture tile
  tint: [number, number, number];
  rough?: number; // roughness multiplier
  normal?: number; // normal strength
  porosity?: number; // how much rain darkens it (0..1)
  metal?: number;
  emissive?: [number, number, number];
}

const E = (r: number, g: number, b: number): [number, number, number] => [r, g, b];
const ROWS: Record<number, Row> = {
  [MAT.CONCRETE]: { layer: LAYER.CONCRETE, tile: 2.4, tint: E(1, 1, 1), porosity: 0.85 },
  [MAT.CONCRETE_DARK]: { layer: LAYER.CONCRETE, tile: 2.4, tint: E(0.6, 0.6, 0.62), porosity: 0.85 },
  [MAT.SLAB]: { layer: LAYER.CONCRETE, tile: 1.8, tint: E(0.6, 0.59, 0.58), porosity: 0.85 },
  [MAT.ASPHALT]: { layer: LAYER.ASPHALT, tile: 2.0, tint: E(1, 1, 1), porosity: 0.7 },
  [MAT.PAVING]: { layer: LAYER.PAVING, tile: 2.4, tint: E(1, 0.98, 0.96), porosity: 0.75 },
  [MAT.TILE]: { layer: LAYER.MOSAIC, tile: 1.2, tint: E(1, 1, 1), porosity: 0.25 },
  [MAT.METAL]: { layer: LAYER.PAINTED_METAL, tile: 1.5, tint: E(0.5, 0.56, 0.54), porosity: 0.2, normal: 0.7 },
  [MAT.RUST]: { layer: LAYER.RUST, tile: 1.5, tint: E(1, 1, 1), porosity: 0.5 },
  [MAT.CORRUGATED]: { layer: LAYER.CORRUGATED, tile: 1.2, tint: E(1, 1, 1), porosity: 0.3, normal: 1.4 },
  [MAT.GLASS]: { layer: LAYER.PLASTER, tile: 2.4, tint: E(0.07, 0.08, 0.09), rough: 0.15, porosity: 0, normal: 0.1 },
  [MAT.PLASTER]: { layer: LAYER.PLASTER, tile: 2.4, tint: E(0.8, 0.74, 0.64), porosity: 0.8 },
  [MAT.RUBBLE]: { layer: LAYER.RUBBLE, tile: 2.0, tint: E(1, 0.98, 0.95), porosity: 0.85, normal: 1.3 },
  [MAT.TARP]: { layer: LAYER.TARP, tile: 1.0, tint: E(1, 1, 1), porosity: 0.3 },
  [MAT.WATER_BED]: { layer: LAYER.MOSAIC, tile: 1.2, tint: E(0.55, 0.6, 0.55), porosity: 0.3 },
  // Emissive blanks: dark plastic face + emission (budget: <= ~2.5x).
  [MAT.EMISSIVE_GREEN]: { layer: LAYER.PLASTER, tile: 1, tint: E(0.05, 0.05, 0.05), emissive: E(1.1, 2.6, 1.25) },
  [MAT.EMISSIVE_WARM]: { layer: LAYER.PLASTER, tile: 1, tint: E(0.05, 0.05, 0.05), emissive: E(2.5, 1.6, 0.8) },
  [MAT.EMISSIVE_CYAN]: { layer: LAYER.PLASTER, tile: 1, tint: E(0.05, 0.05, 0.05), emissive: E(0.35, 1.9, 2.5) },
  [MAT.EMISSIVE_MAGENTA]: { layer: LAYER.PLASTER, tile: 1, tint: E(0.05, 0.05, 0.05), emissive: E(2.5, 0.38, 1.3) },
  [MAT.EMISSIVE_AMBER]: { layer: LAYER.PLASTER, tile: 1, tint: E(0.05, 0.05, 0.05), emissive: E(2.6, 1.25, 0.28) },
  [MAT.FACADE_CONCRETE]: { layer: LAYER.CONCRETE, tile: 2.4, tint: E(0.86, 0.85, 0.83), porosity: 0.85 },
  [MAT.FACADE_PLASTER]: { layer: LAYER.PLASTER, tile: 2.4, tint: E(1, 1, 1), porosity: 0.8, normal: 0.6 },
  [MAT.FACADE_TILE]: { layer: LAYER.MOSAIC, tile: 1.2, tint: E(1, 1, 1), porosity: 0.25 },
  [MAT.PAINTED_WALL]: { layer: LAYER.PLASTER, tile: 2.4, tint: E(0.66, 0.72, 0.64), porosity: 0.3, normal: 0.6 },
};

export interface UberOptions {
  tex: MaterialTextures;
  /** Simulation time (s) for ripples. */
  time: { value: number };
  /** Parallax occlusion mapping steps (0 = off; High 8, Photo 16). */
  pomSteps?: number;
}

/**
 * Applies its SSR MRT only while a pass MRT with colour targets is active (the main scene pass). Renders without
 * an MRT (shadow maps: depth only; the planar reflector) would otherwise output only the material MRT, which for
 * a depth-only target is an empty struct.
 */
class UberMaterial extends THREE.MeshStandardNodeMaterial {
  ssrMRT: N = null;
  override setupLightingModel(): N {
    return new CityLightingModel();
  }
  override setup(builder: N): N {
    const r = builder.renderer;
    const rt = r.getRenderTarget();
    this.mrtNode = this.ssrMRT && r.getMRT() !== null && rt !== null && rt.textures.length > 0 ? this.ssrMRT : null;
    return super.setup(builder);
  }
}

export function createUberMaterial(o: UberOptions): THREE.MeshStandardNodeMaterial {
  const rowsA: THREE.Vector4[] = []; // layer, tile, roughMul, normal
  const rowsB: THREE.Vector4[] = []; // tint rgb, porosity
  const rowsC: THREE.Vector4[] = []; // emissive rgb, metal
  for (let i = 0; i < MAT_COUNT; i++) {
    const r = ROWS[i] ?? { layer: LAYER.CONCRETE, tile: 2.4, tint: E(0.5, 0.5, 0.5) };
    rowsA.push(new THREE.Vector4(r.layer, r.tile, r.rough ?? 1, r.normal ?? 1));
    rowsB.push(new THREE.Vector4(r.tint[0], r.tint[1], r.tint[2], r.porosity ?? 0.5));
    const e = r.emissive ?? E(0, 0, 0);
    rowsC.push(new THREE.Vector4(e[0], e[1], e[2], r.metal ?? 0));
  }
  const TA: N = uniformArray(rowsA, 'vec4');
  const TB: N = uniformArray(rowsB, 'vec4');
  const TC: N = uniformArray(rowsC, 'vec4');
  const { albedo: ALB, detail: DET } = o.tex;
  const time: N = o.time;

  const m = new UberMaterial();

  // ---- shared per-fragment values (built once, referenced by every output node) ----
  const surf: N = attribute('surf', 'vec4');
  const fac: N = attribute('fac', 'vec2');
  const id: N = int(surf.x.mul(255).add(0.5));
  const alive: N = surf.z;
  const ao = sampleAO();
  const rowA: N = TA.element(id);
  const rowB: N = TB.element(id);
  const rowC: N = TC.element(id);
  const layer: N = int(rowA.x);
  const pw: N = positionWorld;
  const ng: N = normalize(normalWorld);
  const an: N = abs(ng);
  const isY: N = an.y.greaterThan(max(an.x, an.z));
  const isX: N = an.x.greaterThanEqual(an.z).and(isY.not());
  // Dominant-axis frame: T x B = Nax (see PROGRESS for the derivation).
  const sx: N = select(ng.x.greaterThanEqual(0), float(1), float(-1));
  const sz: N = select(ng.z.greaterThanEqual(0), float(1), float(-1));
  const sy: N = select(ng.y.greaterThanEqual(0), float(1), float(-1));
  const Nax: N = select(isY, vec3(0, sy, 0), select(isX, vec3(sx, 0, 0), vec3(0, 0, sz)));
  const T: N = select(isY, vec3(1, 0, 0), select(isX, vec3(0, 0, sx.negate()), vec3(sz, 0, 0)));
  const B: N = cross(Nax, T);
  const uvW: N = vec2(dot(pw, T), dot(pw, B)); // metres in the face plane
  let uv1: N = uvW.div(rowA.y);
  // Explicit gradients from the un-parallaxed coordinates, taken in uniform control flow: POM picks its hit uv per
  // pixel (derivatives jump at occlusion edges) and the triplanar fetches sit inside a branch.
  const gX: N = dFdx(uv1);
  const gY: N = dFdy(uv1);
  const steps = o.pomSteps ?? 0;
  if (steps > 0) {
    // Parallax occlusion mapping on the detail height (b): linear search into a 3 cm relief (scaled by the
    // material's normal strength), unrolled so every sample stays in uniform control flow, then a secant step.
    const Vv: N = normalize(cameraPosition.sub(pw));
    const vz: N = max(dot(Vv, Nax), 0.25);
    const depthM: N = float(0.03).mul(rowA.w);
    const dir: N = vec2(dot(Vv, T), dot(Vv, B)).div(vz).mul(depthM.div(rowA.y));
    let prevD: N = float(0);
    let prevH: N = float(0); // (layer depth - surface depth) at the previous step; < 0 above the surface
    let hitUV: N = uv1.sub(dir);
    let done: N = bool(false);
    for (let i = 1; i <= steps; i++) {
      const d = i / steps;
      const uvi: N = uv1.sub(dir.mul(d));
      const sd: N = float(1).sub(texture(DET, uvi).depth(layer).grad(gX, gY).b); // surface depth 0..1
      const diff: N = float(d).sub(sd);
      const hitNow: N = done.not().and(diff.greaterThanEqual(0));
      // Secant between the previous (above) and current (below) sample.
      const t: N = prevH.negate().div(max(diff.sub(prevH), 1e-4));
      const dHit: N = mix(prevD, float(d), clamp(t, 0, 1));
      hitUV = select(hitNow, uv1.sub(dir.mul(dHit)), hitUV);
      done = done.or(hitNow);
      prevD = float(d);
      prevH = diff;
    }
    uv1 = select(rowA.w.greaterThan(0.3), hitUV, uv1);
  }
  // Anti-repetition: a second sample at a non-integer scale and offset, blended by a macro mask.
  const macro: N = texture(ALB, uvW.div(24)).depth(int(LAYER.MACRO));
  const uv2: N = uv1.mul(0.413).add(vec2(0.31, 0.17)).add(vec2(uv1.y.mul(0.07), 0));
  const wRep: N = smoothstep(0.35, 0.68, macro.r).mul(0.55);
  const A0: N = mix(texture(ALB, uv1).depth(layer).grad(gX, gY), texture(ALB, uv2).depth(layer).grad(gX.mul(0.413), gY.mul(0.413)), wRep);
  const D0: N = mix(texture(DET, uv1).depth(layer).grad(gX, gY), texture(DET, uv2).depth(layer).grad(gX.mul(0.413), gY.mul(0.413)), wRep);
  // Triplanar blend where the surface is oblique (rubble, tilted slabs, stair soffits): the box mapping above
  // covers axis-aligned faces (almost all of the city) with one projection; oblique fragments blend all three.
  // Detail normals are blended in world space and re-expressed in the dominant frame (T, B) used downstream.
  const w4: N = an.mul(an).mul(an.mul(an));
  const w3: N = w4.div(w4.x.add(w4.y).add(w4.z));
  const oblique: N = max(w3.x, max(w3.y, w3.z)).lessThan(0.96);
  const uvX: N = vec2(pw.z.mul(sx.negate()), pw.y).div(rowA.y); // T (0,0,-sx), B (0,1,0)
  const uvY: N = vec2(pw.x, pw.z.mul(sy.negate())).div(rowA.y); // T (1,0,0),   B (0,0,-sy)
  const uvZ: N = vec2(pw.x.mul(sz), pw.y).div(rowA.y); //          T (sz,0,0),  B (0,1,0)
  const gXx: N = dFdx(uvX), gXy: N = dFdy(uvX), gYx: N = dFdx(uvY), gYy: N = dFdy(uvY), gZx: N = dFdx(uvZ), gZy: N = dFdy(uvZ);
  const tA = (uv: N, gx: N, gy: N): N => texture(ALB, uv).depth(layer).grad(gx, gy);
  const tD = (uv: N, gx: N, gy: N): N => texture(DET, uv).depth(layer).grad(gx, gy);
  const A: N = Fn(() => {
    const r: N = A0.toVar();
    If(oblique, () => {
      r.assign(tA(uvX, gXx, gXy).mul(w3.x).add(tA(uvY, gYx, gYy).mul(w3.y)).add(tA(uvZ, gZx, gZy).mul(w3.z)));
    });
    return r;
  })();
  const D: N = Fn(() => {
    const r: N = D0.toVar();
    If(oblique, () => {
      const dx: N = tD(uvX, gXx, gXy);
      const dy: N = tD(uvY, gYx, gYy);
      const dz: N = tD(uvZ, gZx, gZy);
      const px: N = vec3(0, 0, sx.negate()).mul(dx.r.mul(2).sub(1)).add(vec3(0, 1, 0).mul(dx.g.mul(2).sub(1)));
      const py: N = vec3(1, 0, 0).mul(dy.r.mul(2).sub(1)).add(vec3(0, 0, sy.negate()).mul(dy.g.mul(2).sub(1)));
      const pz: N = vec3(sz, 0, 0).mul(dz.r.mul(2).sub(1)).add(vec3(0, 1, 0).mul(dz.g.mul(2).sub(1)));
      const pert: N = px.mul(w3.x).add(py.mul(w3.y)).add(pz.mul(w3.z));
      r.assign(vec4(
        dot(pert, T).mul(0.5).add(0.5), dot(pert, B).mul(0.5).add(0.5),
        dx.b.mul(w3.x).add(dy.b.mul(w3.y)).add(dz.b.mul(w3.z)), dx.a.mul(w3.x).add(dy.a.mul(w3.y)).add(dz.a.mul(w3.z)),
      ));
    });
    return r;
  })();
  const cavity: N = D.a;
  const up: N = clamp(ng.y, 0, 1);
  const side: N = float(1).sub(an.y);
  const isFacade: N = id.greaterThanEqual(int(MAT.FACADE_CONCRETE)).and(fac.x.greaterThanEqual(0));

  // ---- base albedo / roughness ----
  // Per-face hue for plaster and tile facades (faded paint / tile colour families).
  const planeKey: N = floor(dot(pw, abs(Nax)).mul(4).add(0.5));
  const faceSeed: N = hash(uint(int(planeKey)).mul(uint(2654435761)).add(uint(select(isX, int(1), int(2)))));
  const pastel: N = select(
    faceSeed.lessThan(0.25), vec3(0.78, 0.62, 0.58), select(faceSeed.lessThan(0.5), vec3(0.6, 0.72, 0.62),
      select(faceSeed.lessThan(0.75), vec3(0.8, 0.76, 0.62), vec3(0.58, 0.64, 0.72))));
  let tint: N = rowB.xyz;
  tint = select(id.equal(int(MAT.FACADE_PLASTER)), pastel, tint);
  let base: N = A.rgb.mul(A.rgb).mul(tint);
  // Tile facades: tone the mosaic towards one colour family per face.
  base = select(id.equal(int(MAT.FACADE_TILE)), mix(base, vec3(dot(base, vec3(0.33))).mul(pastel.mul(1.4)), 0.6), base);
  // Tarps: per-quad colour from a hashed palette.
  const qh: N = hash(uint(int(floor(pw.x.mul(0.25)).add(floor(pw.z.mul(0.45)).mul(97)))));
  const tarpCol: N = select(qh.lessThan(0.3), vec3(0.05, 0.14, 0.34), select(qh.lessThan(0.55), vec3(0.36, 0.05, 0.04),
    select(qh.lessThan(0.8), vec3(0.08, 0.24, 0.1), vec3(0.45, 0.18, 0.03))));
  base = select(id.equal(int(MAT.TARP)), base.mul(tarpCol).mul(1.6), base);
  // Two-tone institutional paint: darker glossier dado on the lower 1.1 m of every floor (stair core).
  const dado: N = id.equal(int(MAT.PAINTED_WALL)).and(fract(pw.y.div(3)).lessThan(0.37)).and(side.greaterThan(0.5));
  base = select(dado, base.mul(vec3(0.42, 0.55, 0.45)), base);
  let rough: N = select(dado, A.a.mul(0.6), A.a.mul(rowA.z));

  // ---- weathering (reads AO only through the abstraction) ----
  const grimeAO: N = float(1).sub(ao.ambient).mul(0.55);
  const grimeBase: N = smoothstep(1.4, 0.0, pw.y).mul(side).mul(0.5);
  // Rain streaks: run down from each slab edge (every 3 m), stronger in dead zones.
  const floorFrac: N = fract(pw.y.div(3).add(0.06));
  const streakN: N = texture(ALB, vec2(uvW.x.div(7), pw.y.div(55))).depth(int(LAYER.MACRO)).g;
  const streak: N = smoothstep(0.52, 0.78, streakN).mul(smoothstep(0.0, 0.5, floorFrac)).mul(side)
    .mul(float(0.45).add(float(1).sub(alive).mul(0.55))).mul(ao.sky.mul(0.6).add(0.4));
  const grime: N = clamp(grimeAO.add(grimeBase).add(streak.mul(0.6)).add(float(1).sub(cavity).mul(0.3)), 0, 0.85);
  base = mix(base, base.mul(vec3(0.32, 0.29, 0.26)), grime);
  // Rust creeping from edges and crevices on metal.
  const isMetal: N = id.equal(int(MAT.METAL)).or(id.equal(int(MAT.CORRUGATED)));
  const rustAmt: N = select(isMetal, smoothstep(0.35, 0.75, float(1).sub(cavity).add(macro.r.mul(0.6)).add(float(1).sub(alive).mul(0.4))), float(0));
  base = mix(base, vec3(0.16, 0.06, 0.025), rustAmt.mul(0.85));
  rough = mix(rough, float(0.88), rustAmt);
  // Moss / green growth on up-facing surfaces and wall bases in dead zones.
  const dead: N = float(1).sub(alive);
  const mossMask: N = smoothstep(0.35, 0.75, macro.b.add(float(1).sub(cavity).mul(0.3)))
    .mul(max(smoothstep(0.55, 0.9, up), grimeBase.mul(0.8))).mul(smoothstep(0.25, 0.75, dead)).mul(ao.sky.mul(0.5).add(0.5));
  base = mix(base, vec3(0.045, 0.075, 0.025).mul(float(0.7).add(macro.r.mul(0.6))), mossMask.mul(0.9));
  rough = mix(rough, float(0.92), mossMask);

  // ---- wetness and puddles ----
  const porosity: N = rowB.w;
  // Rain exposure from sky visibility; street-level ground is wet regardless (runoff, drips from above).
  const groundWet: N = smoothstep(0.6, 0.95, up).mul(smoothstep(1.2, 0.2, pw.y)).mul(0.85);
  const wet: N = clamp(max(ao.sky.mul(mix(float(0.55), float(1), up)), groundWet), 0, 1);
  base = base.mul(mix(float(1), float(1).sub(porosity.mul(0.55)), wet));
  rough = mix(rough, rough.mul(0.3).add(0.05), wet.mul(0.9));
  // Two incommensurate scales (one rotated) so the puddle layout never visibly repeats along an alley.
  const uvR: N = vec2(uvW.x.mul(0.8).sub(uvW.y.mul(0.6)), uvW.x.mul(0.6).add(uvW.y.mul(0.8)));
  const puddleField: N = texture(ALB, uvW.div(7.5)).depth(int(LAYER.MACRO)).a.mul(0.62)
    .add(texture(ALB, uvR.div(17.3).add(vec2(0.37, 0.61))).depth(int(LAYER.MACRO)).a.mul(0.38)).sub(0.5).div(0.73).add(0.5);
  const puddle: N = smoothstep(0.56, 0.64, puddleField.add(float(1).sub(cavity).mul(0.25)).add(float(1).sub(ao.ambient).mul(0.15)))
    .mul(smoothstep(0.92, 0.98, ng.y)).mul(smoothstep(0.35, 0.7, wet));
  base = mix(base, base.mul(0.35), puddle);
  rough = mix(rough, float(0.025), puddle);

  // Ripples: rain drops on puddles; expanding rings in a jittered grid (two layers).
  const ripple = Fn(([p, t]: [N, N]) => {
    let g: N = vec2(0, 0);
    for (let k = 0; k < 2; k++) {
      const q: N = p.mul(k === 0 ? 2.6 : 3.7).add(vec2(k * 0.37, k * 0.71));
      const c: N = floor(q);
      const f: N = fract(q);
      const h1: N = hash(uint(int(c.x)).mul(uint(73856093)).bitXor(uint(int(c.y)).mul(uint(19349663))).add(uint(k * 7)));
      const h2: N = hash(uint(int(c.x)).mul(uint(83492791)).bitXor(uint(int(c.y)).mul(uint(2971215073))).add(uint(k * 13)));
      const ph: N = fract(t.mul(0.9 + k * 0.23).add(h1));
      const ctr: N = vec2(h1.mul(0.6).add(0.2), h2.mul(0.6).add(0.2));
      const dv: N = f.sub(ctr);
      const d: N = length(dv);
      const r: N = ph.mul(0.45);
      const ring: N = sin(d.sub(r).mul(70)).mul(exp(abs(d.sub(r)).mul(-22))).mul(float(1).sub(ph)).mul(float(1).sub(smoothstep(0.35, 0.5, d)));
      g = g.add(dv.div(max(d, 0.001)).mul(ring));
    }
    return g;
  });
  const rip: N = Fn(() => {
    const g: N = vec2(0, 0).toVar();
    If(puddle.greaterThan(0.01), () => {
      g.assign(ripple(uvW, time).mul(puddle).mul(0.35));
    });
    return g;
  })();

  // ---- normal ----
  const nT: N = D.rg.mul(2).sub(1).mul(rowA.w).mul(float(1).sub(puddle));
  const nTS: N = vec3(nT.x.add(rip.x), nT.y.add(rip.y), 1);
  const nW: N = normalize(T.mul(nTS.x).add(B.mul(nTS.y)).add(ng.mul(nTS.z)));

  // ---- windows + interior mapping (facades only) ----
  // Cheap classification outside the branch; the interior mapping itself only runs inside window openings.
  const bayU: N = fac.x;
  const floorV: N = fac.y;
  const cell: N = vec2(fract(bayU), fract(floorV));
  const bayI: N = floor(bayU);
  const floorI: N = floor(floorV);
  const winH: N = hash(uint(int(bayI)).mul(uint(374761393)).add(uint(int(floorI)).mul(uint(668265263))).add(uint(int(planeKey)).mul(uint(2246822519))));
  const wW: N = mix(float(0.5), float(0.82), fract(faceSeed.mul(7.31)));
  const ground: N = floorI.lessThan(0.5);
  const wHalf: N = select(ground, float(0.46), wW.mul(0.5));
  const sill: N = select(ground, float(0.04), float(0.3));
  const head: N = float(0.8);
  const hasWin: N = isFacade.and(winH.greaterThan(0.08)).and(pw.y.greaterThan(0.2));
  const dxC: N = abs(cell.x.sub(0.5));
  const inWin: N = hasWin.and(dxC.lessThan(wHalf)).and(cell.y.greaterThan(sill)).and(cell.y.lessThan(head));
  const frameW = 0.025;
  const inGlass: N = inWin.and(dxC.lessThan(wHalf.sub(frameW))).and(cell.y.greaterThan(sill.add(frameW * 1.5)))
    .and(cell.y.lessThan(head.sub(frameW * 1.5))).and(dxC.greaterThan(select(wHalf.greaterThan(0.33), float(frameW * 0.5), float(-1))));
  const reveal: N = hasWin.and(inWin.not()).and(dxC.lessThan(wHalf.add(0.04))).and(cell.y.greaterThan(sill.sub(0.03))).and(cell.y.lessThan(head.add(0.02)));
  const roomH: N = hash(uint(int(floor(bayU.div(2)))).mul(uint(1597334677)).add(uint(int(floorI)).mul(uint(3812015801))).add(uint(int(planeKey))));
  const broken: N = alive.lessThan(0.35).and(roomH.lessThan(0.45));
  const boarded: N = alive.lessThan(0.5).and(roomH.greaterThan(0.45)).and(roomH.lessThan(0.62));
  const shutter: N = ground.and(roomH.lessThan(0.45));
  const V: N = normalize(pw.sub(cameraPosition));
  const fresnel: N = pow(float(1).sub(clamp(dot(V.negate(), ng), 0, 1)), 4);

  // Interior emission (rgb) for glass pixels of intact, unshuttered windows; zero elsewhere.
  const interiorFn = Fn(() => {
    const out: N = vec3(0, 0, 0).toVar();
    If(inGlass.and(broken.not()).and(boarded.not()).and(shutter.not()), () => {
      // Lit fraction rises with the zone's "alive" value.
      const lit: N = fract(winH.mul(13.7)).lessThan(float(0.06).add(alive.mul(0.45)));
      // Room: 2 bays wide (~2.4 m), one floor high, 3.6 m deep.
      const vx: N = dot(V, T).div(2.4);
      const vy: N = dot(V, B).div(3.0);
      const vz: N = max(dot(V, Nax.negate()), 0.02).div(3.6);
      const p0: N = vec3(fract(bayU.div(2)), cell.y, 0);
      const tx: N = abs(select(vx.greaterThan(0), float(1).sub(p0.x), p0.x.negate()).div(select(abs(vx).lessThan(1e-4), float(1e-4), vx)));
      const ty: N = abs(select(vy.greaterThan(0), float(1).sub(p0.y), p0.y.negate()).div(select(abs(vy).lessThan(1e-4), float(1e-4), vy)));
      const tz: N = float(1).div(vz);
      const tHit: N = min(min(tx, ty), tz);
      const hit: N = p0.add(vec3(vx, vy, vz).mul(tHit));
      const onBack: N = tz.lessThanEqual(min(tx, ty));
      const onY: N = ty.lessThanEqual(tx).and(onBack.not());
      const wallCol: N = select(roomH.lessThan(0.33), vec3(0.42, 0.36, 0.26), select(roomH.lessThan(0.66), vec3(0.26, 0.34, 0.3), vec3(0.32, 0.32, 0.37)));
      const stripes: N = float(0.85).add(sin(hit.x.mul(40).add(hit.z.mul(40))).mul(0.08));
      let room: N = select(onBack, wallCol.mul(stripes), select(onY, select(vy.lessThan(0), vec3(0.16, 0.1, 0.06), vec3(0.5, 0.48, 0.45)), wallCol.mul(0.9)));
      const furn: N = onBack.and(hit.y.lessThan(mix(float(0.25), float(0.45), roomH))).and(abs(hit.x.sub(fract(roomH.mul(3.1)))).lessThan(0.22));
      room = select(furn, room.mul(0.3), room);
      const sil: N = onBack.and(fract(roomH.mul(29.3)).lessThan(0.07))
        .and(length(vec2(hit.x.sub(0.5).mul(2.2), hit.y.sub(0.55))).lessThan(0.28).or(length(vec2(hit.x.sub(0.5).mul(3.0), hit.y.sub(0.86).mul(3.0))).lessThan(0.16)));
      room = select(sil, vec3(0.005), room);
      // Light: tungsten / fluorescent / TV. Falls off with depth and away from the ceiling fixture; corners darker.
      const lk: N = fract(roomH.mul(5.7));
      const lightC: N = select(lk.lessThan(0.55), vec3(1.0, 0.66, 0.36), select(lk.lessThan(0.85), vec3(0.68, 0.9, 1.0), vec3(0.3, 0.4, 1.0)));
      // Room lighting: one point lamp per room (ceiling lamp; TV rooms: a low blue source at the back), inverse-
      // square falloff and Lambert on the hit face, plus darkened edges/corners. This gives the depth cues (bright
      // ceiling pool, darker floor and far corners) that make the box read as a room rather than a flat panel.
      const Pm: N = hit.mul(vec3(2.4, 3.0, 3.6)); // metres: x across, y up, z into the room
      const isTV: N = lk.greaterThanEqual(0.85);
      const Lp: N = select(isTV, vec3(fract(roomH.mul(3.7)).mul(1.2).add(0.6), 0.7, 3.1),
        vec3(fract(roomH.mul(3.7)).mul(0.8).add(0.8), 2.75, fract(roomH.mul(7.1)).mul(1.4).add(1.2)));
      const dL: N = Lp.sub(Pm);
      const d2: N = dot(dL, dL);
      const nRoom: N = select(onBack, vec3(0, 0, -1), select(onY, select(vy.lessThan(0), vec3(0, 1, 0), vec3(0, -1, 0)),
        select(vx.greaterThan(0), vec3(-1, 0, 0), vec3(1, 0, 0))));
      const lambert: N = clamp(dot(nRoom, dL.div(sqrt(max(d2, 1e-4)))), 0, 1).mul(0.75).add(0.25);
      const fluoro: N = lk.greaterThanEqual(0.55).and(isTV.not());
      const atten: N = select(fluoro, float(0.55).add(float(0.6).div(d2.mul(0.12).add(1))), float(1.6).div(d2.mul(0.35).add(1)));
      // Edge darkening: distance to the hit face's borders in its own 2D coordinates.
      const fc: N = select(onBack, hit.xy, select(onY, hit.xz, hit.zy));
      const eD: N = min(min(fc.x, float(1).sub(fc.x)), min(fc.y, float(1).sub(fc.y)));
      const edgeAO: N = smoothstep(0.0, 0.14, eD).mul(0.5).add(0.5);
      const roomLit: N = room.mul(lightC).mul(atten).mul(lambert).mul(edgeAO).mul(select(ground, float(1.5), float(1.0)));
      let interior: N = select(lit, roomLit, room.mul(0.008));
      // Curtains / blinds in the glass plane (they glow when the room is lit).
      const cur: N = fract(roomH.mul(11.3));
      const gx: N = cell.x.sub(0.5).div(wHalf).mul(0.5).add(0.5);
      const curtain: N = cur.lessThan(0.3).and(gx.lessThan(0.28).or(gx.greaterThan(0.72)));
      const blinds: N = cur.greaterThan(0.3).and(cur.lessThan(0.45)).and(fract(cell.y.mul(36)).lessThan(0.55));
      const fabric: N = select(cur.lessThan(0.15), vec3(0.4, 0.1, 0.08), vec3(0.42, 0.37, 0.28));
      interior = select(curtain, select(lit, fabric.mul(lightC).mul(0.75), fabric.mul(0.008)), interior);
      interior = select(blinds, select(lit, lightC.mul(0.4), vec3(0.008)), interior);
      out.assign(interior.mul(float(1).sub(fresnel.mul(0.7))).mul(float(1).sub(grime.mul(0.4))));
    });
    return out;
  });
  const winEmit: N = interiorFn();
  const shutterStripes: N = float(0.75).add(sin(uvW.y.mul(TAU_ * 13)).mul(0.25));
  const glassRefl: N = vec3(0.05, 0.04, 0.05).mul(fresnel.mul(0.8).add(0.08)).mul(float(1).sub(macro.r.mul(0.5)));
  const winAlb: N = select(boarded, vec3(0.18, 0.12, 0.07), select(shutter, vec3(0.3, 0.31, 0.32).mul(shutterStripes), select(broken, vec3(0.004), glassRefl)));
  const winRough: N = select(boarded, float(0.9), select(shutter, float(0.45), select(broken, float(1), float(0.05))));
  const frameAlb: N = vec3(0.07, 0.07, 0.075);

  // ---- outputs ----
  let albedo: N = base;
  albedo = select(reveal, albedo.mul(0.35), albedo);
  albedo = select(inWin.and(inGlass.not()), frameAlb, albedo);
  albedo = select(inGlass, winAlb, albedo);
  let roughOut: N = rough;
  roughOut = select(inGlass, winRough, roughOut);
  const emissive: N = rowC.xyz.add(winEmit);
  // Glass is flat: no texture normal on it.
  const nOut: N = select(inGlass, ng, nW);

  m.colorNode = vec4(clamp(albedo, 0, 1), 1);
  m.roughnessNode = clamp(roughOut, 0.02, 1);
  m.metalnessNode = rowC.w;
  m.normalNode = normalize(cameraViewMatrix.mul(vec4(nOut, 0)).xyz);
  m.emissiveNode = emissive;
  m.aoNode = ao.ambient;
  // SSR weight for the post pipeline: puddles mirror-like, wet ground and glass a fresnel-ish sheen, dry
  // surfaces nothing. `output` is listed so a render without a pass MRT (the planar reflector) keeps its colour.
  const sheen: N = clamp(puddle.add(wet.mul(float(1).sub(roughOut)).mul(0.55).mul(mix(float(0.25), float(1), up))).add(select(inGlass.and(broken.not()), float(0.25), float(0))), 0, 1);
  // b: how much screen-space AO may darken the lit result (emitters keep their full brightness).
  const aoDirect: N = float(1).sub(clamp(dot(emissive, vec3(0.3, 0.5, 0.2)).mul(4), 0, 1));
  m.ssrMRT = mrt({ output, refl: vec3(sheen.mul(float(0.35).add(fresnel.mul(0.65))), clamp(roughOut, 0.02, 1), aoDirect) });
  return m;
}

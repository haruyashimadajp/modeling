// The uber material (PLAN §5.4): one node material for all city geometry. The per-vertex `surf` attribute
// (matId, ao, alive, sky) selects a row of the material table, which picks a baked texture-array layer, tile size,
// tint and wetness response. Box (dominant-axis) mapping in world space: no UVs needed.
//
// Layers on top of the texture: anti-repetition (a grid-aligned shifted second sample picked by a macro mask),
// weathering (AO grime, wall-base and storey-line dirt, soot, rain streaks from sills and slab edges, stains, paint
// fade, rust, moss in dead zones), wetness (darkening, roughness drop, puddles with rain ripples from rain.ts), and
// procedural windows with interior mapping on facade materials (rooms and shops lit or dark by zone; curtains,
// blinds, silhouettes; broken/boarded/shuttered states). See pick() for the shader-structure rule.

import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { MAT, MAT_COUNT } from '../gen/types';
import { LAYER, type MaterialTextures } from './textures';
import { sampleAO } from './ao';
import { rainRipple, rippleFade, footprint } from './rain';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;
const {
  Fn, attribute, uniformArray, texture, vec2, vec3, vec4, float, int, uint, hash, mix, smoothstep, fract,
  floor, abs, max, min, clamp, sin, dot, normalize, sqrt, cross, select, length, pow, positionWorld, normalWorldGeometry,
  cameraPosition, cameraViewMatrix, If, mrt, output, bool, dFdx, dFdy, packNormalToRGB,
} = TSL as any;
const TAU_ = 6.283185307179586;
/**
 * Branchless select. Plain TSL select() compiles to if/else blocks, and a shared node first built inside a branch is
 * regenerated in every branch and again for every material output (colour, roughness, normal, emissive, MRT): the
 * shader had grown to 12k lines with ~340 texture fetches for ~15 distinct ones. Rule: any select whose operands are
 * not constants or trivially cheap uses pick(), and If() bodies only reference cheap nodes (anything heavy is
 * computed before, or applied after, the branch).
 * mix() by a 0/1 weight, not r187's select().uniformFlow(): that ternary dropped the results of operands that
 * contain Fn/If blocks (the triplanar and interior Fns: every surface rendered flat). Operands must therefore stay
 * finite (0 * NaN = NaN): divisions in them are guarded.
 */
const pick = (c: N, a: N, b: N): N => mix(b, a, float(c));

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
  [MAT.TARP]: { layer: LAYER.TARP, tile: 2.4, tint: E(1, 1, 1), porosity: 0.3 },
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
  [MAT.ROOF]: { layer: LAYER.ASPHALT, tile: 2.4, tint: E(1.7, 1.62, 1.55), porosity: 0.55, normal: 0.8 },
  [MAT.CABLE]: { layer: LAYER.PLASTER, tile: 2.4, tint: E(0.035, 0.035, 0.04), rough: 0.6, porosity: 0.15, normal: 0.15 },
  [MAT.PLASTIC]: { layer: LAYER.PLASTER, tile: 1.2, tint: E(1, 1, 1), rough: 0.55, porosity: 0.15, normal: 0.25 },
  [MAT.PAPER]: { layer: LAYER.PLASTER, tile: 0.8, tint: E(1, 1, 1), rough: 0.8, porosity: 0.9, normal: 0.1 },
};

export interface UberOptions {
  tex: MaterialTextures;
  /** Simulation time (s) for ripples. */
  time: THREE.UniformNode<"float", number>;
  /** Parallax occlusion mapping steps (0 = off; High 8, Photo 16). */
  pomSteps?: number;
  /** Debug view of the weathering masks (?debugweather=1): r streaks, g grime, b stains. */
  debugWeather?: boolean;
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
    // Only into the scene pass that carries the normal + refl attachments (not the TAA-only MRT, not the reflector).
    const pm = r.getMRT();
    this.mrtNode = this.ssrMRT && pm !== null && pm.has('refl') && rt !== null ? this.ssrMRT : null;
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
  // Facade cells (D7): the generator's layout, per vertex (MeshBuilder.CellAttr). fac = (x from the window centre,
  // v above the storey floor, cell width, storey height) in metres; win = (half width, sill, head) in mm/65535 + the
  // cell code; wab = the window above (half width, centre offset + 32.768 m, sill).
  const fac: N = attribute('fac', 'vec4');
  const winA: N = attribute('win', 'vec4');
  const wabA: N = attribute('wab', 'vec4');
  const MMU = 65.535;
  const code: N = int(winA.w.mul(65535).add(0.5));
  const wState: N = code.bitAnd(int(7));
  const wShop: N = code.shiftRight(int(3)).bitAnd(int(3));
  const wGeom: N = code.shiftRight(int(5)).bitAnd(int(1)).equal(int(1));
  const wStyle: N = code.shiftRight(int(6)).bitAnd(int(3));
  const wGlassQ: N = code.shiftRight(int(8)).bitAnd(int(1)).equal(int(1));
  const wSeed: N = code.shiftRight(int(9)).bitAnd(int(127));
  const halfW: N = winA.x.mul(MMU);
  const sillM: N = winA.y.mul(MMU);
  const headM: N = winA.z.mul(MMU);
  const chF: N = max(fac.w, 0.5);
  const id: N = int(surf.x.mul(255).add(0.5));
  const alive: N = surf.z;
  const ao = sampleAO();
  const rowA: N = TA.element(id);
  const rowB: N = TB.element(id);
  const rowC: N = TC.element(id);
  const layer: N = int(rowA.x);
  const pw: N = positionWorld;
  // Geometric normal. (TSL's `normalWorld` outside the normal build is the material's own shading normal, so
  // using it here made every 'geometric' test and the SSR trace normal follow the detail normal.)
  const ng: N = normalize(normalWorldGeometry);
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
  // Anti-repetition: a second sample of the same tile at the same scale (feature size stays constant), shifted by
  // an offset hashed per 3x3-tile block (block rows staggered by 1.5 tiles so the borders don't form a lattice).
  // Offsets are multiples of (1/2, 1/4) tile, so every layer's grid (formwork joints, paving, mosaic, corrugation)
  // stays aligned while the noise content differs. A macro mask picks the variant; the blend fades out at block
  // borders, where the offset changes. Blocks come from the un-parallaxed uv (POM moves < 1 cm).
  const macro: N = texture(ALB, uvW.div(24)).depth(int(LAYER.MACRO));
  const uvB: N = vec2(uv1.x.add(fract(floor(uv1.y.div(3)).mul(0.5)).mul(3)), uv1.y).div(3);
  const blk: N = floor(uvB);
  const bh: N = hash(uint(int(blk.x)).mul(uint(1103515245)).bitXor(uint(int(blk.y)).mul(uint(2654435761))).add(uint(int(layer)).mul(uint(97))));
  const off2: N = vec2(floor(bh.mul(2)).mul(0.5), floor(fract(bh.mul(7.7)).mul(3)).add(1).mul(0.25));
  const fb: N = fract(uvB);
  const blkFade: N = smoothstep(0.0, 0.08, min(min(fb.x, float(1).sub(fb.x)), min(fb.y, float(1).sub(fb.y))));
  const wRep: N = smoothstep(0.42, 0.58, macro.r).mul(blkFade);
  const steps = o.pomSteps ?? 0;
  if (steps > 0) {
    // Parallax occlusion mapping on the detail height (b): linear search, unrolled so every sample stays in uniform
    // control flow, then a secant step. It searches the dominant anti-repetition variant's heights.
    const Vv: N = normalize(cameraPosition.sub(pw));
    const vz: N = max(dot(Vv, Nax), 0.25);
    // Relief depth per material (rubble chunks deep, paving joints ~1.5 cm, mosaic grout a few mm), faded out
    // past ~12 m where it is sub-pixel anyway (the loop is unrolled, so this saves the effect, not the taps).
    const relief: N = select(id.equal(int(MAT.RUBBLE)), float(0.07), select(id.equal(int(MAT.PAVING)), float(0.015),
      select(id.equal(int(MAT.CORRUGATED)), float(0.025), select(id.equal(int(MAT.TILE)).or(id.equal(int(MAT.FACADE_TILE))), float(0.004), float(0.02)))));
    const depthM: N = relief.mul(smoothstep(12.0, 5.0, length(cameraPosition.sub(pw))));
    const dir: N = vec2(dot(Vv, T), dot(Vv, B)).div(vz).mul(depthM.div(rowA.y));
    const offP: N = pick(wRep.greaterThan(0.5), off2, vec2(0, 0));
    let prevD: N = float(0);
    let prevH: N = float(0); // (layer depth - surface depth) at the previous step; < 0 above the surface
    let hitUV: N = uv1.sub(dir);
    let done: N = bool(false);
    for (let i = 1; i <= steps; i++) {
      const d = i / steps;
      const uvi: N = uv1.sub(dir.mul(d));
      const sd: N = float(1).sub(texture(DET, uvi.add(offP)).depth(layer).grad(gX, gY).b); // surface depth 0..1
      const diff: N = float(d).sub(sd);
      const hitNow: N = done.not().and(diff.greaterThanEqual(0));
      // Secant between the previous (above) and current (below) sample.
      const t: N = prevH.negate().div(max(diff.sub(prevH), 1e-4));
      const dHit: N = mix(prevD, float(d), clamp(t, 0, 1));
      hitUV = pick(hitNow, uv1.sub(dir.mul(dHit)), hitUV);
      done = done.or(hitNow);
      prevD = float(d);
      prevH = diff;
    }
    uv1 = pick(rowA.w.greaterThan(0.3), hitUV, uv1);
  }
  const uv2: N = uv1.add(off2);
  const A0: N = mix(texture(ALB, uv1).depth(layer).grad(gX, gY), texture(ALB, uv2).depth(layer).grad(gX, gY), wRep);
  const D0: N = mix(texture(DET, uv1).depth(layer).grad(gX, gY), texture(DET, uv2).depth(layer).grad(gX, gY), wRep);
  // Triplanar blend where the surface is oblique (rubble, tilted slabs, stair soffits): the box mapping above
  // covers axis-aligned faces (almost all of the city) with one projection; oblique fragments blend all three.
  // Detail normals are blended in world space and re-expressed in the dominant frame (T, B) used downstream.
  // The six gradients are declared as vars before the branch: TSL builds a node where it is first referenced, so
  // without toVar() the dFdx/dFdy would land inside the (non-uniform) If.
  const w4: N = an.mul(an).mul(an.mul(an));
  const w3: N = w4.div(w4.x.add(w4.y).add(w4.z));
  const oblique: N = max(w3.x, max(w3.y, w3.z)).lessThan(0.96);
  const uvX: N = vec2(pw.z.mul(sx.negate()), pw.y).div(rowA.y); // T (0,0,-sx), B (0,1,0)
  const uvY: N = vec2(pw.x, pw.z.mul(sy.negate())).div(rowA.y); // T (1,0,0),   B (0,0,-sy)
  const uvZ: N = vec2(pw.x.mul(sz), pw.y).div(rowA.y); //          T (sz,0,0),  B (0,1,0)
  const tA = (uv: N, g: N): N => texture(ALB, uv).depth(layer).grad(g.xy, g.zw);
  const tD = (uv: N, g: N): N => texture(DET, uv).depth(layer).grad(g.xy, g.zw);
  const grads = (): N[] => [vec4(dFdx(uvX), dFdy(uvX)).toVar(), vec4(dFdx(uvY), dFdy(uvY)).toVar(), vec4(dFdx(uvZ), dFdy(uvZ)).toVar()];
  const A: N = Fn(() => {
    const [gx, gy, gz] = grads();
    const r: N = A0.toVar();
    If(oblique, () => {
      r.assign(tA(uvX, gx).mul(w3.x).add(tA(uvY, gy).mul(w3.y)).add(tA(uvZ, gz).mul(w3.z)));
    });
    return r;
  })();
  const D: N = Fn(() => {
    const [gx, gy, gz] = grads();
    const r: N = D0.toVar();
    If(oblique, () => {
      const dx: N = tD(uvX, gx);
      const dy: N = tD(uvY, gy);
      const dz: N = tD(uvZ, gz);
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
  const isFacade: N = id.greaterThanEqual(int(MAT.FACADE_CONCRETE)).and(id.lessThanEqual(int(MAT.FACADE_TILE))).and(fac.z.greaterThan(0));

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
  base = pick(id.equal(int(MAT.FACADE_TILE)), mix(base, vec3(dot(base, vec3(0.33))).mul(pastel.mul(1.4)), 0.6), base);
  // Painted metal: one paint colour per face (municipal green, faded blue, oxide red, grey); the rust in the chips
  // (high roughness) keeps its own colour.
  const metalPaint: N = select(faceSeed.lessThan(0.3), vec3(0.62, 0.85, 0.66), select(faceSeed.lessThan(0.55), vec3(0.6, 0.72, 0.95),
    select(faceSeed.lessThan(0.75), vec3(0.95, 0.55, 0.45), vec3(0.85, 0.85, 0.85))));
  base = pick(id.equal(int(MAT.METAL)), base.mul(mix(metalPaint, vec3(1), smoothstep(0.6, 0.8, A.a))), base);
  // Tarps: per-quad colour from a hashed palette.
  const qh: N = hash(uint(int(floor(pw.x.mul(0.25)).add(floor(pw.z.mul(0.45)).mul(97)))));
  const tarpCol: N = select(qh.lessThan(0.3), vec3(0.05, 0.14, 0.34), select(qh.lessThan(0.55), vec3(0.36, 0.05, 0.04),
    select(qh.lessThan(0.8), vec3(0.08, 0.24, 0.1), vec3(0.45, 0.18, 0.03))));
  base = pick(id.equal(int(MAT.TARP)), base.mul(tarpCol).mul(1.6), base);
  // Moulded plastic: one saturated colour per object (the generator's tint index in the cell code slot).
  const pk_: N = code.bitAnd(int(7));
  const plasticCol: N = select(pk_.equal(int(0)), vec3(0.55, 0.06, 0.04), select(pk_.equal(int(1)), vec3(0.05, 0.16, 0.45),
    select(pk_.equal(int(2)), vec3(0.6, 0.45, 0.04), select(pk_.equal(int(3)), vec3(0.06, 0.32, 0.12),
      select(pk_.equal(int(4)), vec3(0.55, 0.55, 0.5), select(pk_.equal(int(5)), vec3(0.6, 0.22, 0.03),
        select(pk_.equal(int(6)), vec3(0.04, 0.3, 0.34), vec3(0.45, 0.1, 0.25))))))));
  base = pick(id.equal(int(MAT.PLASTIC)), plasticCol.mul(mix(float(0.75), float(1.05), dot(A.rgb, vec3(0.33)))), base);
  // Printed paper (posters, flyers, stickers, cardboard). Background colour from the tint index; the layout seed
  // picks a header block, text lines of random length with glyph gaps, and sometimes a photo panel. Poster-local
  // uv in fac.xy. Litter (uv 0) shows only the background (the bottom-left margin is always blank).
  const isPaper: N = id.equal(int(MAT.PAPER));
  const lay: N = code.shiftRight(int(3)).bitAnd(int(63));
  const pu: N = fac.x.clamp(0, 1);
  const pv: N = fac.y.clamp(0, 1);
  const paperBg: N = select(pk_.equal(int(0)), vec3(0.62, 0.6, 0.52), select(pk_.equal(int(1)), vec3(0.7, 0.58, 0.12),
    select(pk_.equal(int(2)), vec3(0.68, 0.3, 0.42), select(pk_.equal(int(3)), vec3(0.3, 0.55, 0.6),
      select(pk_.equal(int(4)), vec3(0.36, 0.25, 0.14), select(pk_.equal(int(5)), vec3(0.4, 0.58, 0.32),
        select(pk_.equal(int(6)), vec3(0.6, 0.1, 0.07), vec3(0.7, 0.7, 0.66))))))));
  const lh: N = hash(uint(lay).mul(uint(2654435761)));
  const inkRed: N = lh.lessThan(0.35);
  const ink: N = select(inkRed, vec3(0.45, 0.03, 0.02), vec3(0.03, 0.03, 0.035));
  const inMargin: N = pu.greaterThan(0.08).and(pu.lessThan(0.92)).and(pv.greaterThan(0.06)).and(pv.lessThan(0.94));
  // Header: a solid band with knocked-out glyph blocks.
  const hdrY0: N = mix(float(0.7), float(0.8), lh);
  const gx: N = floor(pu.mul(mix(float(5), float(9), fract(lh.mul(7.3)))));
  const gh: N = hash(uint(gx.add(lay.toFloat().mul(13)).add(200)));
  const header: N = inMargin.and(pv.greaterThan(hdrY0)).and(gh.greaterThan(0.18));
  // Body text: lines every 0.06 with a random length; glyph gaps along each line.
  const ln: N = floor(pv.div(0.06));
  const lnh: N = hash(uint(ln.add(lay.toFloat().mul(31)).add(500)));
  const glyph: N = hash(uint(floor(pu.mul(28)).add(ln.mul(57)).add(lay.toFloat().mul(7))));
  const text: N = inMargin.and(pv.lessThan(hdrY0.sub(0.06))).and(pv.greaterThan(0.12)).and(fract(pv.div(0.06)).lessThan(0.42))
    .and(pu.lessThan(mix(float(0.35), float(0.92), lnh))).and(glyph.greaterThan(0.22));
  // Photo panel (half the layouts): a dark smudge block with a colour cast, replacing the upper text.
  const hasPic: N = fract(lh.mul(3.7)).lessThan(0.5);
  const pic: N = hasPic.and(inMargin).and(pv.greaterThan(0.38)).and(pv.lessThan(hdrY0.sub(0.05)));
  const picCol: N = mix(vec3(0.05, 0.05, 0.06), paperBg.mul(0.5), smoothstep(0.3, 0.8, A.r));
  let paperCol: N = paperBg;
  paperCol = select(text, mix(paperBg, ink, 0.85), paperCol);
  paperCol = select(pic, picCol, paperCol);
  paperCol = select(header, ink, paperCol);
  // Age: sun and rain bleach some sheets toward grey; grime from the albedo layer.
  paperCol = mix(paperCol, vec3(dot(paperCol, vec3(0.33))).mul(0.9), fract(lh.mul(11.1)).mul(0.5));
  base = pick(isPaper, paperCol.mul(mix(float(0.7), float(1.0), dot(A.rgb, vec3(0.33)))), base);
  // Two-tone institutional paint: darker glossier dado on the lower 1.1 m of every floor (stair core).
  const dado: N = id.equal(int(MAT.PAINTED_WALL)).and(fract(pw.y.div(3)).lessThan(0.37)).and(side.greaterThan(0.5));
  base = pick(dado, base.mul(vec3(0.42, 0.55, 0.45)), base);
  // Roofs: bitumen membrane in 1 m rolls with a lighter lap and a tar bead at each seam, square repair patches,
  // sun-faded tone drifting with the macro noise. (Ponding and moss are added below with the other weathering.)
  const isRoof: N = id.equal(int(MAT.ROOF));
  const rx: N = fract(pw.x);
  const lap: N = smoothstep(0.0, 0.01, rx).mul(smoothstep(0.075, 0.06, rx));
  const bead: N = smoothstep(0.012, 0.004, abs(rx.sub(0.075)));
  const pc: N = floor(pw.xz.div(1.6));
  const ph: N = hash(uint(int(pc.x)).mul(uint(73856093)).bitXor(uint(int(pc.y)).mul(uint(19349663))));
  const pf2: N = fract(pw.xz.div(1.6));
  const patchR: N = float(ph.greaterThan(0.78)).mul(smoothstep(0.1, 0.13, min(min(pf2.x, pf2.y), min(float(1).sub(pf2.x), float(1).sub(pf2.y)))));
  const roofBase: N = base.mul(mix(float(0.8), float(1.25), macro.r)).mul(float(1).add(lap.mul(0.35))).mul(float(1).sub(bead.mul(0.6)))
    .mul(mix(float(1), mix(float(0.55), float(1.4), fract(ph.mul(9.1))), patchR));
  base = pick(isRoof, roofBase, base);
  let rough: N = A.a.mul(pick(dado, float(0.6), rowA.z));

  // ---- weathering (reads AO only through the abstraction) ----
  const dead: N = float(1).sub(alive);
  const grimeAO: N = float(1).sub(ao.ambient).mul(0.55);
  const grimeBase: N = smoothstep(1.4, 0.0, pw.y).mul(side).mul(0.5);
  // Storey lines every 3 m: dirt settles just above each slab line (ledges, balcony edges); soot and water
  // staining hang in a band below each slab edge.
  // On facades the storey comes from the generator (extensions have lower storeys); elsewhere every 3 m.
  const mAbove: N = select(isFacade, fac.y.add(0.18), fract(pw.y.div(3).add(0.06)).mul(3)); // metres above the dirt line
  const ledge: N = smoothstep(0.5, 0.0, mAbove).mul(side).mul(0.22);
  const dSlab: N = select(isFacade, chF, float(3)).sub(mAbove); // metres below the slab edge above
  // Soot / water band below each slab edge, its depth varying along the wall (value noise every 25 cm) so it hangs
  // in fingers instead of a ruled stripe.
  const sx0: N = floor(uvW.x.div(0.25));
  const sn0: N = hash(uint(int(sx0)).mul(uint(2654435761)).bitXor(uint(int(floor(pw.y.div(3)))).mul(uint(97))));
  const sn1: N = hash(uint(int(sx0.add(1))).mul(uint(2654435761)).bitXor(uint(int(floor(pw.y.div(3)))).mul(uint(97))));
  const sootLen: N = mix(float(0.12), float(0.9), mix(sn0, sn1, smoothstep(0.0, 1.0, fract(uvW.x.div(0.25)))));
  const soot: N = smoothstep(sootLen, 0.0, dSlab).mul(side).mul(float(0.3).add(macro.r.mul(0.5))).mul(float(0.45).add(dead.mul(0.55)));
  // Rain streaks, readable at 5-30 m: soft tracks 8-30 cm wide that widen as they run down, from slab-edge drip
  // points (one candidate per 45 cm column) and from both ends of every window sill, plus a short dirty wash under
  // the sill. Longer and denser in dead zones; broken up along their length; on any wall the rain reaches
  // (alley walls included), none indoors.
  const colW = 0.45;
  const colX: N = uvW.x.div(colW);
  const ch: N = hash(uint(int(floor(colX))).mul(uint(2246822519)).bitXor(uint(int(planeKey)).mul(uint(3266489917))));
  const ch2: N = fract(ch.mul(7.13).add(0.31));
  const sHw: N = mix(float(0.04), float(0.15), fract(ch.mul(3.71))).mul(dSlab.mul(0.12).add(1));
  const sCtr: N = mix(float(0.15), float(colW - 0.15), fract(ch.mul(11.3)));
  const sProf: N = pow(float(1).sub(smoothstep(0.0, sHw, abs(fract(colX).mul(colW).sub(sCtr)))), 1.5);
  const sLen: N = mix(float(0.6), float(3.0), ch).mul(dead.mul(0.8).add(1));
  const slabStreak: N = float(ch2.lessThan(float(0.3).add(dead.mul(0.35)))).mul(sProf).mul(float(1).sub(smoothstep(0.0, sLen, dSlab)));
  // Sill ends: tracks from both ends of this cell's own window sill, and from the window in the storey above (its
  // tracks run on down through this storey). Positions come from the generator's cells, so a track always hangs
  // under a window that exists. fac.x is metres from this cell's window centre, fac.y metres above the floor.
  const wh: N = hash(uint(wSeed).mul(uint(1597334677)).add(uint(int(planeKey))));
  const eHw0: N = mix(float(0.05), float(0.11), fract(wh.mul(13.7)));
  const eLen: N = mix(float(0.8), float(2.6), fract(wh.mul(5.3))).mul(dead.mul(0.6).add(1));
  const track = (dEnd: N, dSill: N): N => pow(float(1).sub(smoothstep(0.0, eHw0.mul(dSill.mul(0.2).add(1)), dEnd)), 1.5)
    .mul(float(1).sub(smoothstep(0.0, eLen, dSill))).mul(smoothstep(0.0, 0.05, dSill));
  const ownWin: N = wState.notEqual(int(0)).and(wStyle.notEqual(int(3))).and(fac.y.lessThan(sillM));
  const dOwn: N = abs(abs(fac.x).sub(halfW));
  const aHW: N = wabA.x.mul(MMU);
  const aOff: N = wabA.y.mul(MMU).sub(32.768);
  const dAb: N = min(abs(fac.x.sub(aOff.sub(aHW))), abs(fac.x.sub(aOff.add(aHW))));
  const dSillAb: N = chF.sub(fac.y).add(wabA.z.mul(MMU));
  const sillEnd: N = float(isFacade.and(wh.lessThan(float(0.7).add(dead.mul(0.3))))).mul(max(
    track(dOwn, sillM.sub(fac.y)).mul(float(ownWin)),
    track(dAb, dSillAb).mul(float(aHW.greaterThan(0.05))),
  ));
  // Break-up along each track: 1D value noise per column (cheaper than another array fetch).
  const by: N = pw.y.mul(1.3);
  const brkCol = (cx: N): N => mix(
    hash(uint(int(cx)).mul(uint(668265263)).bitXor(uint(int(floor(by))).mul(uint(374761393)))),
    hash(uint(int(cx)).mul(uint(668265263)).bitXor(uint(int(floor(by).add(1))).mul(uint(374761393)))),
    smoothstep(0.0, 1.0, fract(by)));
  // Blended across neighbouring columns too, so sill tracks (placed per bay) get no steps at column borders.
  const brk: N = mix(brkCol(floor(colX)), brkCol(floor(colX).add(1)), smoothstep(0.0, 1.0, fract(colX)));
  const streak: N = max(slabStreak, sillEnd).mul(mix(float(0.45), float(1), smoothstep(0.15, 0.6, brk)))
    .mul(smoothstep(0.5, 0.8, side))
    // Exposure: sky-visible walls, and every facade (deep courtyard walls read ~0 sky in the voxel volume yet still
    // carry run-off from the storeys above); interiors (painted walls, no facade coordinates) stay clean.
    .mul(max(smoothstep(0.03, 0.2, ao.sky).mul(float(id.notEqual(int(MAT.PAINTED_WALL)))), float(isFacade)));
  // Broad water stains: tall soft blotches (the macro layer's streak channel at 24 m: ~0.7 m wide, metres tall).
  const stain: N = smoothstep(0.62, 0.85, macro.g).mul(side).mul(float(0.45).add(dead.mul(0.4)));
  const grime: N = clamp(grimeAO.add(grimeBase).add(ledge).add(soot).add(float(1).sub(cavity).mul(0.3)).add(dead.mul(0.12)), 0, 0.85);
  base = mix(base, base.mul(vec3(0.32, 0.29, 0.26)), grime);
  base = mix(base, base.mul(vec3(0.5, 0.48, 0.45)), stain);
  base = mix(base, base.mul(vec3(0.4, 0.38, 0.35)), streak);
  rough = mix(rough, rough.mul(0.75), streak);
  // Per-bay paint fade on facades (each bay and floor weathered a little differently).
  const bayH: N = hash(uint(wSeed).mul(uint(374761393)).bitXor(uint(int(floor(pw.y.div(3)))).mul(uint(1274126177))).add(uint(int(planeKey))));
  base = pick(isFacade, base.mul(mix(float(0.8), float(1.12), bayH)), base);
  // Rust creeping from edges and crevices on metal.
  const isMetal: N = id.equal(int(MAT.METAL)).or(id.equal(int(MAT.CORRUGATED)));
  const rustAmt: N = float(isMetal).mul(smoothstep(0.35, 0.75, float(1).sub(cavity).add(macro.r.mul(0.6)).add(dead.mul(0.4))));
  base = mix(base, vec3(0.16, 0.06, 0.025), rustAmt.mul(0.85));
  rough = mix(rough, float(0.88), rustAmt);
  // Moss / green growth on up-facing surfaces, wall bases and the wettest streak zones in dead zones.
  const mossMask: N = smoothstep(0.35, 0.75, macro.b.add(float(1).sub(cavity).mul(0.3)))
    .mul(max(max(smoothstep(0.55, 0.9, up), grimeBase.mul(0.8)), streak.mul(0.6)))
    .mul(max(smoothstep(0.25, 0.75, dead), up.mul(smoothstep(0.7, 0.95, ao.sky)).mul(smoothstep(2.5, 5.0, pw.y)).mul(0.6))).mul(ao.sky.mul(0.5).add(0.5));
  base = mix(base, mix(vec3(0.13, 0.24, 0.045), vec3(0.17, 0.2, 0.06), macro.g).mul(float(0.75).add(macro.r.mul(0.5))), mossMask.mul(0.9));
  rough = mix(rough, float(0.92), mossMask);

  // ---- wetness and puddles ----
  const porosity: N = rowB.w;
  // Rain exposure from sky visibility; street-level ground is wet regardless (runoff, drips from above).
  const groundWet: N = smoothstep(0.6, 0.95, up).mul(smoothstep(1.2, 0.2, pw.y)).mul(0.85);
  const wet: N = clamp(max(ao.sky.mul(mix(float(0.55), float(1), up)), groundWet), 0, 1);
  base = base.mul(mix(float(1), float(1).sub(porosity.mul(0.55)), wet));
  // Wet but drained surfaces keep most of their roughness (wet stone ~0.5-0.65, not a mirror); the glossy water
  // film is reserved for puddles and the low runoff areas around them (below) and for joints/cavities. Roughness
  // also drifts with the macro noise so a wet floor is patchy rather than one uniform sheen.
  rough = mix(rough, rough.mul(0.62).add(0.07), wet.mul(0.85)).mul(mix(float(0.85), float(1.15), macro.b));
  rough = mix(rough, rough.mul(0.5), float(1).sub(cavity).mul(wet).mul(0.6));
  // Moss holds water but doesn't film over: it stays matte, so it reads as growth rather than another puddle.
  rough = max(rough, mossMask.mul(0.75));
  // Flat roofs (above street level, open to the sky): dark tide-marks of dried ponding and wind-blown dirt.
  base = mix(base, base.mul(vec3(0.5, 0.47, 0.42)), smoothstep(0.45, 0.72, macro.g).mul(up).mul(smoothstep(0.7, 0.95, ao.sky)).mul(smoothstep(2.5, 5.0, pw.y)).mul(0.85));
  // Two incommensurate scales (one rotated) so the puddle layout never visibly repeats along an alley.
  const uvR: N = vec2(uvW.x.mul(0.8).sub(uvW.y.mul(0.6)), uvW.x.mul(0.6).add(uvW.y.mul(0.8)));
  const puddleField: N = texture(ALB, uvW.div(7.5)).depth(int(LAYER.MACRO)).a.mul(0.62)
    .add(texture(ALB, uvR.div(17.3).add(vec2(0.37, 0.61))).depth(int(LAYER.MACRO)).a.mul(0.38)).sub(0.5).div(0.73).add(0.5);
  // No puddles on rubble (its cell-border cavities made tiny neon-catching mirrors); wet rubble stays matte-ish.
  const isRubble: N = id.equal(int(MAT.RUBBLE));
  const pf: N = puddleField.add(float(1).sub(cavity).mul(0.2)).add(float(1).sub(ao.ambient).mul(0.05)).add(float(isRoof).mul(0.06)); // roofs pond
  const pondable: N = smoothstep(0.92, 0.98, ng.y).mul(smoothstep(0.35, 0.7, wet)).mul(select(isRubble, float(0), float(1))).mul(float(1).sub(mossMask));
  const puddle: N = smoothstep(0.57, 0.65, pf).mul(pondable);
  // Silt ring just outside each puddle (same field, so it never fills a puddle that rubble or moss suppressed).
  const rim: N = smoothstep(0.5, 0.57, pf).mul(float(1).sub(smoothstep(0.57, 0.65, pf))).mul(pondable);
  base = mix(base, base.mul(vec3(0.55, 0.5, 0.42)), rim.mul(0.6));
  base = mix(base, base.mul(0.35), puddle);
  // Runoff film: the shallow margin where water collects before it ponds (same field, just below the puddle
  // threshold), glossy but not a mirror.
  const runoff: N = smoothstep(0.535, 0.58, pf).mul(float(1).sub(puddle)).mul(pondable);
  rough = mix(rough, float(0.14), runoff.mul(0.8));
  rough = mix(rough, float(0.025), puddle);
  rough = pick(isRubble, max(rough, float(0.22)), rough);

  // Ripples: rain drops on puddles (shared with the flood water, see rain.ts), faded with distance.
  const rip: N = Fn(() => {
    const fp: N = footprint(uvW).toVar(); // derivatives before the branch
    const g: N = vec2(0, 0).toVar();
    If(puddle.greaterThan(0.01), () => {
      g.assign(rainRipple(uvW, time, fp));
    });
    return g;
  })().mul(puddle).mul(0.06).mul(rippleFade());

  // ---- normal ----
  // Detail normal eased off at grazing view angles (raking light turned concrete pores into stucco lumps).
  const nDotV: N = clamp(dot(normalize(cameraPosition.sub(pw)), ng), 0, 1);
  const nT: N = D.rg.mul(2).sub(1).mul(rowA.w).mul(float(1).sub(puddle)).mul(mix(float(0.55), float(1), smoothstep(0.05, 0.35, nDotV)));
  const nTS: N = vec3(nT.x.add(rip.x), nT.y.add(rip.y), 1);
  const nW: N = normalize(T.mul(nTS.x).add(B.mul(nTS.y)).add(ng.mul(nTS.z)));

  // ---- windows + interior mapping (facades only) ----
  // The generator decides which cells have windows, their size, style and state (D7); this only draws them. Flat
  // cells (beyond ~20 m from the route) draw the whole window procedurally; near the route the opening, reveals and
  // sill are real geometry and the glass plane at the back carries the frame and the interior.
  const isShop: N = wStyle.equal(int(3));
  const ground: N = isShop;
  const hasWin: N = isFacade.and(wState.notEqual(int(0)));
  const dxC: N = abs(fac.x);
  const inWin: N = hasWin.and(pick(wGeom, wGlassQ, dxC.lessThan(halfW).and(fac.y.greaterThan(sillM)).and(fac.y.lessThan(headM))));
  const frameW: N = select(isShop, float(0.06), float(0.04));
  // Mullion: sliders and wider casements; shopfronts get a transom bar instead.
  const mull: N = wStyle.equal(int(1)).or(wStyle.equal(int(0)).and(halfW.greaterThan(0.42)));
  const inGlass: N = inWin.and(dxC.lessThan(halfW.sub(frameW))).and(fac.y.greaterThan(sillM.add(frameW.mul(1.5))))
    .and(fac.y.lessThan(headM.sub(frameW.mul(1.5)))).and(dxC.greaterThan(select(mull, frameW.mul(0.5), float(-1))))
    .and(isShop.not().or(abs(fac.y.sub(headM.sub(0.42))).greaterThan(0.025)));
  const reveal: N = hasWin.and(wGeom.not()).and(inWin.not()).and(dxC.lessThan(halfW.add(0.04))).and(fac.y.greaterThan(sillM.sub(0.09))).and(fac.y.lessThan(headM.add(0.06)));
  const roomH: N = hash(uint(wSeed).mul(uint(1597334677)).add(uint(int(planeKey)).mul(uint(3812015801))).add(uint(int(floor(pw.y.div(3))))));
  const broken: N = wState.equal(int(3));
  const boarded: N = wState.equal(int(4));
  const shutter: N = wState.equal(int(5));
  const litW: N = wState.equal(int(1));
  // Room box around the window (centred on it): at least 2.4 m wide, one storey high, 3.6 m deep (shops 4.5 m).
  const roomW: N = max(halfW.mul(2).add(0.8), float(2.4));
  const roomD: N = select(isShop, float(4.5), float(3.6));
  const V: N = normalize(pw.sub(cameraPosition));
  const fresnel: N = pow(float(1).sub(clamp(dot(V.negate(), ng), 0, 1)), 4);

  // Interior emission (rgb) for glass pixels of intact, unshuttered windows; zero elsewhere.
  const interiorFn = Fn(() => {
    const out: N = vec3(0, 0, 0).toVar();
    If(inGlass.and(broken.not()).and(boarded.not()).and(shutter.not()), () => {
      // Lit fraction rises with the zone's "alive" value.
      const lit: N = litW;
      const vx: N = dot(V, T).div(roomW);
      const vy: N = dot(V, B).div(chF);
      const vz: N = max(dot(V, Nax.negate()), 0.02).div(roomD);
      const p0: N = vec3(fac.x.div(roomW).add(0.5), fac.y.div(chF), 0);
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
      room = pick(furn, room.mul(0.3), room);
      const sil: N = onBack.and(ground.not()).and(fract(roomH.mul(29.3)).lessThan(0.07))
        .and(length(vec2(hit.x.sub(0.5).mul(2.2), hit.y.sub(0.55))).lessThan(0.28).or(length(vec2(hit.x.sub(0.5).mul(3.0), hit.y.sub(0.86).mul(3.0))).lessThan(0.16)));
      room = pick(sil, vec3(0.005), room);
      // Shops (ground floor), three kinds: general store (shelving), drinks shop (glass-door coolers on the back
      // wall), noodle bar (high counter, lit menu board).
      const isStore: N = wShop.equal(int(1));
      const isDrinks: N = wShop.equal(int(2));
      const isBar: N = wShop.equal(int(3));
      // Shelving on the back and side walls, boards every 20 cm with goods between them.
      const sc: N = select(onBack, hit.x, hit.z);
      const sb: N = fract(hit.y.mul(8));
      const ih: N = hash(uint(int(floor(sc.mul(30)))).mul(uint(9781)).add(uint(int(floor(hit.y.mul(8)))).mul(uint(6271))).add(uint(int(roomH.mul(4096)))));
      const shelfZone: N = isStore.and(onY.not()).and(hit.y.greaterThan(0.28)).and(hit.y.lessThan(0.9));
      const goods: N = shelfZone.and(sb.greaterThan(0.14)).and(sb.lessThan(mix(float(0.45), float(0.95), ih))).and(ih.greaterThan(0.22));
      const goodsCol: N = select(ih.lessThan(0.45), vec3(0.3, 0.12, 0.07), select(ih.lessThan(0.65), vec3(0.1, 0.17, 0.26),
        select(ih.lessThan(0.85), vec3(0.32, 0.29, 0.17), vec3(0.15, 0.25, 0.13)))).mul(fract(ih.mul(23.1)).mul(0.6).add(0.5));
      room = pick(shelfZone.and(sb.lessThan(0.1)), vec3(0.05, 0.04, 0.03), room);
      room = pick(goods, goodsCol, room);
      // Counter: a dark band across the lower back wall.
      // Counter: a dark band across the lower back wall (noodle bars: higher, and along the side walls too, which is
      // what an alley view sees).
      room = pick(ground.and(onBack.or(isBar.and(onY.not()))).and(hit.y.lessThan(pick(isBar, float(0.36), float(0.28)))), vec3(0.06, 0.045, 0.035), room);
      // Noodle bars: a strip of posters / menu cards on the side walls above the counter.
      const pk: N = hash(uint(int(floor(sc.mul(5)))).mul(uint(48271)).add(uint(int(roomH.mul(4096)))));
      const poster: N = isBar.and(onBack.not()).and(onY.not()).and(hit.y.greaterThan(0.5)).and(hit.y.lessThan(mix(float(0.62), float(0.72), pk)))
        .and(fract(sc.mul(5)).greaterThan(0.12)).and(fract(sc.mul(5)).lessThan(0.88)).and(pk.greaterThan(0.25));
      room = pick(poster, select(pk.lessThan(0.5), vec3(0.6, 0.18, 0.1), select(pk.lessThan(0.75), vec3(0.62, 0.55, 0.35), vec3(0.2, 0.35, 0.5))), room);
      // Drinks coolers: glass doors along the back and side walls, rows of bottles behind them (emissive, below).
      const dx: N = fract(sc.mul(3));
      const cooler: N = isDrinks.and(onY.not()).and(hit.y.greaterThan(0.08)).and(hit.y.lessThan(0.82));
      const coolerGlass: N = cooler.and(dx.greaterThan(0.06)).and(dx.lessThan(0.94)).and(hit.y.greaterThan(0.11)).and(hit.y.lessThan(0.79));
      const btl: N = hash(uint(int(floor(sc.mul(36)))).mul(uint(7919)).add(uint(int(floor(hit.y.mul(7)))).mul(uint(104729))).add(uint(int(roomH.mul(4096)))));
      const bottle: N = fract(hit.y.mul(7)).lessThan(0.7).and(fract(sc.mul(36)).lessThan(0.6));
      const bottleCol: N = select(btl.lessThan(0.35), vec3(0.9, 0.25, 0.15), select(btl.lessThan(0.6), vec3(0.3, 0.75, 0.35),
        select(btl.lessThan(0.8), vec3(0.95, 0.75, 0.3), vec3(0.4, 0.55, 0.95))));
      // Dim cold backlight between bottles, dark shelf lips every row: a fridge seen through glass, not a light panel.
      const coolerEmit: N = pick(fract(hit.y.mul(7)).greaterThan(0.9), vec3(0.03, 0.035, 0.04),
        pick(bottle, bottleCol.mul(fract(btl.mul(17.3)).mul(0.25).add(0.3)), vec3(0.22, 0.3, 0.36)));
      room = pick(cooler, vec3(0.04), room);
      // Noodle bar: a lit menu board high on the back wall, rows of text.
      const menu: N = isBar.and(onBack).and(hit.y.greaterThan(0.6)).and(hit.y.lessThan(0.8)).and(abs(hit.x.sub(0.5)).lessThan(0.4));
      const ch_: N = hash(uint(int(floor(hit.x.mul(60)))).mul(uint(2971)).add(uint(int(floor(hit.y.mul(40)))).mul(uint(5003))).add(uint(int(roomH.mul(4096)))));
      const txt: N = fract(hit.y.mul(40)).lessThan(0.55).and(ch_.greaterThan(0.35)).and(fract(hit.x.mul(60)).lessThan(0.75));
      const menuEmit: N = pick(txt, vec3(0.12, 0.05, 0.02), select(fract(roomH.mul(9.1)).lessThan(0.5), vec3(1.0, 0.85, 0.55), vec3(0.95, 0.35, 0.18)).mul(1.3));
      // Light: tungsten / fluorescent / TV (not in shops). Falls off with depth and away from the fixture.
      const lk: N = select(ground, fract(roomH.mul(5.7)).mul(select(isBar, float(0.5), float(0.84))), fract(roomH.mul(5.7))); // bars: tungsten
      const lightC: N = select(lk.lessThan(0.55), vec3(1.0, 0.66, 0.36), select(lk.lessThan(0.85), vec3(0.68, 0.9, 1.0), vec3(0.3, 0.4, 1.0)));
      // Room lighting: one point lamp per room (ceiling lamp; TV rooms: a low blue source at the back), inverse-
      // square falloff and Lambert on the hit face, plus darkened edges/corners. This gives the depth cues (bright
      // ceiling pool, darker floor and far corners) that make the box read as a room rather than a flat panel.
      const Pm: N = hit.mul(vec3(roomW, chF, roomD)); // metres: x across, y up, z into the room
      const isTV: N = lk.greaterThanEqual(0.85);
      const Lp: N = select(isTV, vec3(fract(roomH.mul(3.7)).mul(0.5).add(0.25).mul(roomW), 0.7, roomD.sub(0.5)),
        vec3(fract(roomH.mul(3.7)).mul(0.33).add(0.33).mul(roomW), chF.sub(0.25), fract(roomH.mul(7.1)).mul(0.39).add(0.33).mul(roomD)));
      const dL: N = Lp.sub(Pm);
      const d2: N = dot(dL, dL);
      const nRoom: N = select(onBack, vec3(0, 0, -1), select(onY, select(vy.lessThan(0), vec3(0, 1, 0), vec3(0, -1, 0)),
        select(vx.greaterThan(0), vec3(-1, 0, 0), vec3(1, 0, 0))));
      const lambert: N = clamp(dot(nRoom, dL.div(sqrt(max(d2, 1e-4)))), 0, 1).mul(0.75).add(0.25);
      const fluoro: N = lk.greaterThanEqual(0.55).and(isTV.not());
      const atten: N = pick(fluoro, float(0.25).add(float(0.95).div(d2.mul(0.3).add(1))), float(1.6).div(d2.mul(0.35).add(1)));
      // Edge darkening: distance to the hit face's borders in its own 2D coordinates.
      const fc: N = select(onBack, hit.xy, select(onY, hit.xz, hit.zy));
      const eD: N = min(min(fc.x, float(1).sub(fc.x)), min(fc.y, float(1).sub(fc.y)));
      const edgeAO: N = smoothstep(0.0, 0.14, eD).mul(0.5).add(0.5);
      const roomLit: N = room.mul(lightC).mul(atten).mul(lambert).mul(edgeAO).mul(select(ground, float(1.25), float(1.0)));
      let interior: N = pick(lit, roomLit, room.mul(0.008));
      interior = pick(lit.and(coolerGlass), coolerEmit, interior);
      interior = pick(lit.and(menu), menuEmit, interior);
      // Fluorescent rooms: the tube itself, a bright line on the ceiling.
      const tube: N = fluoro.and(onY).and(vy.greaterThan(0)).and(abs(hit.x.sub(0.5)).lessThan(0.018)).and(hit.z.greaterThan(0.2)).and(hit.z.lessThan(0.75));
      interior = pick(lit.and(tube), lightC.mul(2.2), interior);
      // Curtains / blinds in the glass plane (they glow when the room is lit).
      const cur: N = fract(roomH.mul(11.3));
      const gx: N = fac.x.div(max(halfW, 0.05)).mul(0.5).add(0.5);
      const curtain: N = ground.not().and(cur.lessThan(0.3)).and(gx.lessThan(0.28).or(gx.greaterThan(0.72)));
      const blinds: N = ground.not().and(cur.greaterThan(0.3)).and(cur.lessThan(0.45)).and(fract(fac.y.mul(12)).lessThan(0.55));
      const fh: N = fract(cur.mul(37.1));
      const fabric: N = select(fh.lessThan(0.2), vec3(0.4, 0.1, 0.08), select(fh.lessThan(0.4), vec3(0.42, 0.37, 0.28),
        select(fh.lessThan(0.58), vec3(0.12, 0.2, 0.36), select(fh.lessThan(0.76), vec3(0.18, 0.3, 0.16), select(fh.lessThan(0.9), vec3(0.45, 0.3, 0.1), vec3(0.32, 0.14, 0.3))))));
      interior = pick(curtain, fabric.mul(pick(lit, lightC.mul(0.75), vec3(0.008))), interior);
      interior = pick(blinds, pick(lit, lightC.mul(0.4), vec3(0.008)), interior);
      out.assign(interior);
    });
    return out;
  });
  // Fresnel and grime applied outside the branch (nodes referenced inside an If are regenerated there).
  const winEmit: N = interiorFn().mul(float(1).sub(fresnel.mul(0.7))).mul(float(1).sub(grime.mul(0.4)));
  const shutterStripes: N = float(0.75).add(sin(uvW.y.mul(TAU_ * 13)).mul(0.25));
  // Shutters: painted roller slats, a colour per shop, rust blooming from the bottom rail and blotches, dirt
  // splashed up from the street, and the rain streaks from above.
  const shH: N = fract(roomH.mul(17.3));
  const shCol: N = select(shH.lessThan(0.3), vec3(0.4, 0.4, 0.41), select(shH.lessThan(0.48), vec3(0.22, 0.38, 0.28),
    select(shH.lessThan(0.66), vec3(0.2, 0.3, 0.45), select(shH.lessThan(0.84), vec3(0.5, 0.42, 0.18), vec3(0.42, 0.16, 0.1)))));
  const shBot: N = float(1).sub(smoothstep(0.12, 0.54, fac.y));
  // Rust: a ragged band along the bottom rail plus blotches where the paint has failed (detail cavity + macro).
  const shRust: N = smoothstep(0.5, 0.75, D.b.mul(0.45).add(macro.r.mul(0.45)).add(shBot.mul(0.55)).add(dead.mul(0.15)));
  const rustCol: N = mix(vec3(0.3, 0.12, 0.04), vec3(0.2, 0.08, 0.03), macro.g);
  const shutterAlb: N = mix(shCol.mul(shutterStripes), rustCol, shRust.mul(0.9))
    .mul(float(1).sub(grime.mul(0.35))).mul(mix(float(1), float(0.6), streak)).mul(mix(float(0.7), float(1), smoothstep(0.09, 0.9, fac.y)));
  const glassRefl: N = vec3(0.05, 0.04, 0.05).mul(fresnel.mul(0.8).add(0.08)).mul(float(1).sub(macro.r.mul(0.5)));
  const winAlb: N = pick(boarded, vec3(0.18, 0.12, 0.07), pick(shutter, shutterAlb, pick(broken, vec3(0.004), glassRefl)));
  const winRough: N = pick(boarded, float(0.9), pick(shutter, mix(float(0.45), float(0.85), shRust), pick(broken, float(1), float(0.05))));
  // Frames vary per window (self-built: aluminium, white PVC, green-painted steel, dark timber).
  const fk: N = fract(roomH.mul(31.7));
  const frameAlb: N = select(fk.lessThan(0.35), vec3(0.32, 0.33, 0.34), select(fk.lessThan(0.55), vec3(0.55, 0.54, 0.5),
    select(fk.lessThan(0.75), vec3(0.08, 0.16, 0.1), vec3(0.09, 0.06, 0.04)))).mul(float(1).sub(grime.mul(0.5)));

  // ---- outputs ----
  let albedo: N = base;
  albedo = albedo.mul(pick(reveal, float(0.35), float(1)));
  albedo = pick(inWin.and(inGlass.not()), frameAlb, albedo);
  albedo = pick(inGlass, winAlb, albedo);
  let roughOut: N = rough;
  roughOut = pick(inGlass, winRough, roughOut);
  // City-glow fill on sky-exposed surfaces: the overcast is lit from below by the whole city; the dim sky env
  // alone left roofs and rooftop props black. Proportional to sky visibility (alleys barely get it).
  const skyFill: N = albedo.mul(vec3(0.03, 0.021, 0.038)).mul(ao.sky).mul(ao.ambient.mul(0.5).add(0.5)).mul(mix(float(1), float(0.45), up));
  const emissive: N = rowC.xyz.add(winEmit).add(skyFill.mul(float(inGlass.not())));
  // Glass is flat: no texture normal on it. Shutter slats get an analytic rib normal.
  const nShut: N = normalize(ng.add(B.mul(sin(uvW.y.mul(TAU_ * 13).add(1.5708)).mul(0.4))));
  const nOut: N = normalize(pick(inGlass, pick(shutter, nShut, ng), nW));

  m.colorNode = vec4(clamp(albedo, 0, 1), 1);
  m.roughnessNode = clamp(roughOut, 0.02, 1);
  m.metalnessNode = rowC.w;
  m.normalNode = normalize(cameraViewMatrix.mul(vec4(nOut, 0)).xyz);
  m.emissiveNode = emissive;
  m.aoNode = ao.ambient;
  // SSR weight for the post pipeline: puddles mirror-like, wet ground and glass a fresnel-ish sheen, dry
  // surfaces nothing. `output` is listed so a render without a pass MRT (the planar reflector) keeps its colour.
  const sheen: N = float(1).sub(float(isRubble).mul(0.85)).mul(clamp(puddle.add(wet.mul(float(1).sub(roughOut)).mul(0.55).mul(mix(float(0.25), float(1), up))).add(select(inGlass.and(broken.not()).and(shutter.not()), select(ground, float(0.55), float(0.25)), float(0))), 0, 1));
  // b: how much screen-space AO may darken the lit result (emitters keep their full brightness).
  const aoDirect: N = float(1).sub(clamp(dot(emissive, vec3(0.3, 0.5, 0.2)).mul(4), 0, 1));
  // The normal SSR and GTAO trace from: the shading normal pulled 70 % back to the geometric one. Full-strength
  // detail normals (asphalt aggregate, tile bevels), packed to 8 bits, scattered the half-res SSR rays into
  // speckled confetti in the puddles; the lit shading keeps the full normal.
  const nTrace: N = normalize(cameraViewMatrix.mul(vec4(normalize(mix(ng, nOut, 0.3)), 0)).xyz);
  // SSR only where the surface is glossy enough for a single mirror ray: on rougher wet ground the half-res hit
  // mask, blurred by roughness, showed as a speckled cloud (entry puddle). Analytic specular still covers it.
  const sheenG: N = sheen.mul(smoothstep(0.4, 0.15, roughOut));
  m.ssrMRT = mrt({ output, normal: packNormalToRGB(nTrace), refl: vec3(sheenG.mul(float(0.35).add(fresnel.mul(0.65))), clamp(roughOut, 0.02, 1), aoDirect) });
  if (o.debugWeather) {
    // Masks only: unlit (black, fully rough, no specular), no SSR, no GTAO.
    m.colorNode = vec4(0, 0, 0, 1);
    m.roughnessNode = float(1);
    m.metalnessNode = float(0);
    m.emissiveNode = vec3(streak, grime, stain);
    m.ssrMRT = mrt({ output, refl: vec3(0, 1, 0) });
  }
  return m;
}

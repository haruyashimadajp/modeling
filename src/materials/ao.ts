// The single AO abstraction (PLAN §5.4). Every material reads occlusion and rain exposure through these
// functions, so the source can change without touching the weathering code. Layers:
//   (a) coarse 3D AO / sky-visibility volume (worker bake at load)          -> useAOVolume()
//   (b) per-module-variant AO, baked into each kitbash variant's vertices   -> the `surf.y` vertex channel
//       (Phase 3 modules write it; structural geometry leaves it at 1). Multiplied into (a) here.
//   (c) GTAO, screen space                                                   -> post chain (builtin AO context)
// The WebGL2 fallback has no volume: there `surf.y`/`surf.w` carry the legacy per-vertex bake.

import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { attribute, float, texture3D, positionWorld, normalWorldGeometry, vec3, clamp, smoothstep, max } = TSL as any;

export interface AOSample {
  /** Ambient occlusion for indirect light (0 = occluded .. 1 = open). Includes the large-scale sky term. */
  ambient: any;
  /** Sky visibility / rain exposure (0 = sheltered .. 1 = open to the sky). */
  sky: any;
}

let override: (() => AOSample) | null = null;

/** Replace the AO source (e.g. with the baked volume) for materials built afterwards. */
export function setAOSource(fn: (() => AOSample) | null): void {
  override = fn;
}

export function sampleAO(): AOSample {
  if (override) return override();
  const surf = attribute('surf', 'vec4');
  return { ambient: surf.y, sky: surf.w.mul(float(1)) };
}

/**
 * Switch materials to AO layer (a), the coarse (ao, sky) volume baked in the worker. Sampled half a metre out along
 * the normal so a wall reads the air in front of it, not the voxels it is made of. Large-scale only: contact
 * darkening comes from GTAO in the post chain (layer c), module detail from per-variant AO (layer b, Phase 3).
 */
export function useAOVolume(v: { origin: [number, number, number]; cell: number; dims: [number, number, number]; data: Uint8Array }): void {
  const [nx, ny, nz] = v.dims;
  const tex = new THREE.Data3DTexture(v.data, nx, ny, nz);
  tex.format = THREE.RGFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  const origin = vec3(...v.origin);
  const size = vec3(nx * v.cell, ny * v.cell, nz * v.cell);
  setAOSource(() => {
    const p = positionWorld.add(normalWorldGeometry.mul(0.55)); // geometric normal: air in front of the wall
    const s = texture3D(tex, clamp(p.sub(origin).div(size), 0, 1));
    // Above the volume everything is open.
    const above = smoothstep(origin.y.add(size.y).sub(2), origin.y.add(size.y), positionWorld.y);
    const ao = max(s.r, above);
    const sky = max(s.g, above);
    const moduleAO = attribute('surf', 'vec4').y; // layer (b)
    return { ambient: ao.mul(ao).mul(float(0.25).add(sky.mul(0.75))).mul(moduleAO), sky };
  });
}

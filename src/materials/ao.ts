// The single AO abstraction (PLAN §5.4). Every material reads occlusion and rain exposure through these
// functions, so the source can change (per-vertex bake now; the coarse 3D AO/sky volume and per-module AO next)
// without touching the weathering code.

import * as TSL from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { attribute, float } = TSL as any;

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

// Quality presets (PLAN.md §4). Every expensive feature is gated here so a regression can be switched off.

import type { PresetName } from './params';

export interface Preset {
  name: PresetName | 'photo';
  /** Internal render resolution relative to the canvas (device pixels). Upper bound; see targetPixels. */
  resolutionScale: number;
  /** Target internal pixel count (0 = no target). Scale = min(resolutionScale, sqrt(target / devicePixels)). */
  targetPixels: number;
  /** Cap on devicePixelRatio. */
  maxPixelRatio: number;
  /** Lower bound for dynamic resolution (walk mode). */
  minResolutionScale: number;
  dynamicResolution: boolean;
  taa: boolean;
  bloom: boolean;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  /** Light shading: 'clustered' = every generated light live via ClusteredLighting (WebGPU); 'pool' = a fixed
   *  pool of maxLights forward point lights reassigned around the camera (fallback, and the WebGL2 path). */
  lighting: 'clustered' | 'pool';
  /** Pool size when lighting = 'pool'. */
  maxLights: number;
  /** Shadow map size for the few shadow casting lights (0 = no shadows). */
  shadowMapSize: number;
  /** Fog: distance fog only on low, froxels later on medium+. */
  volumetricFog: boolean;
  /** Backdrop city density multiplier. */
  backdropDensity: number;
  /** Tone-mapping exposure. */
  exposure: number;
  /** Resolution of the baked material texture arrays (per layer, square). */
  materialRes: number;
  /** Planar reflection of the flooded courtyard: resolution scale (0 = off). */
  planarReflection: number;
  /** Feature flags for later phases (wired as they are implemented). */
  ssr: boolean;
  /** SSR pass resolution scale. */
  ssrScale: number;
  gtao: boolean;
  /** GTAO resolution scale (reads the scene pass's depth + normal MRT). */
  gtaoScale: number;
  /** Parallax occlusion mapping steps in the uber material (0 = off). */
  pomSteps: number;
  grade: boolean;
  grain: boolean;
}

// Low is the headless "key-art check" preset (Phase 4 acceptance is judged at Low): small resolution,
// no froxel fog, few particles, but it keeps one shadowed light and the screen-space passes once they exist.
const low: Preset = {
  name: 'low',
  resolutionScale: 1,
  targetPixels: 0,
  maxPixelRatio: 1,
  minResolutionScale: 1,
  dynamicResolution: false,
  taa: true,
  bloom: true,
  bloomStrength: 0.35,
  bloomRadius: 0.25,
  bloomThreshold: 0.9,
  lighting: 'clustered',
  maxLights: 24,
  shadowMapSize: 1024,
  volumetricFog: false,
  backdropDensity: 0.5,
  exposure: 1.25,
  planarReflection: 0.75,
  materialRes: 512,
  ssr: true,
  ssrScale: 0.5,
  gtao: true,
  gtaoScale: 0.5,
  pomSteps: 0,
  grade: true,
  grain: false,
};

const medium: Preset = {
  ...low,
  name: 'medium',
  resolutionScale: 1,
  targetPixels: 1920 * 1080,
  maxPixelRatio: 2,
  minResolutionScale: 0.5,
  dynamicResolution: true,
  maxLights: 64,
  shadowMapSize: 1024,
  volumetricFog: true,
  backdropDensity: 1,
  grain: true,
  materialRes: 1024,
};

const high: Preset = {
  ...medium,
  name: 'high',
  resolutionScale: 1,
  targetPixels: 2560 * 1440,
  ssrScale: 0.75,
  // D8: off at High. The A/B pair (?pom=0 vs 8 steps, market and entry) showed no visible difference at walking
  // distance (Phase 2 final art review). ?pom=8 turns it on for the owner's per-pass check (key P toggles it).
  pomSteps: 0,
  minResolutionScale: 0.6,
  // Pool size only matters with ?lights=pool or on the WebGL2 fallback (forward lights are unrolled into every lit
  // shader; ~100+ stalls). The default is clustered lighting with every generated light live.
  maxLights: 64,
  shadowMapSize: 2048,
  backdropDensity: 1.5,
  planarReflection: 0.75,
};

/** Photo is entered at runtime (Phase 7); defined now so code paths can branch on it. */
export const PHOTO: Preset = {
  ...high,
  name: 'photo',
  resolutionScale: 1,
  targetPixels: 0,
  ssrScale: 1,
  minResolutionScale: 1,
  dynamicResolution: false,
  maxLights: 64, // pool fallback only, see High
  shadowMapSize: 4096,
  planarReflection: 1,
  materialRes: 1024, // D4: photo mode re-bakes at 2048 px when entered (Phase 7), never at load
  gtaoScale: 1,
  pomSteps: 16,
};

export const PRESETS: Record<PresetName, Preset> = { low, medium, high };

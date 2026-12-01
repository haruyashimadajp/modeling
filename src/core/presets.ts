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
  /** Max number of dynamic point lights in the scene. */
  maxLights: number;
  /** Shadow map size for the few shadow casting lights (0 = no shadows). */
  shadowMapSize: number;
  /** Fog: distance fog only on low, froxels later on medium+. */
  volumetricFog: boolean;
  /** Backdrop city density multiplier. */
  backdropDensity: number;
  /** Tone-mapping exposure. */
  exposure: number;
  /** Planar reflection of the flooded courtyard: resolution scale (0 = off). */
  planarReflection: number;
  /** Feature flags for later phases (wired as they are implemented). */
  ssr: boolean;
  gtao: boolean;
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
  maxLights: 24,
  shadowMapSize: 1024,
  volumetricFog: false,
  backdropDensity: 0.5,
  exposure: 1.25,
  planarReflection: 0.5,
  ssr: true,
  gtao: true,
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
};

const high: Preset = {
  ...medium,
  name: 'high',
  resolutionScale: 1,
  targetPixels: 2560 * 1440,
  minResolutionScale: 0.6,
  // Forward point lights are unrolled into every lit shader (main + reflection pass); beyond ~100 the shader
  // stalls even headless. Capped until Phase 4's clustered lighting; the pool picks the most relevant.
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
  minResolutionScale: 1,
  dynamicResolution: false,
  maxLights: 64, // see High; Phase 4 clustered lighting raises this
  shadowMapSize: 4096,
  planarReflection: 1,
};

export const PRESETS: Record<PresetName, Preset> = { low, medium, high };

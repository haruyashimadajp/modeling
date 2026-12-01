// Quality presets (PLAN.md §4). Every expensive feature is gated here so a regression can be switched off.

import type { PresetName } from './params';

export interface Preset {
  name: PresetName | 'photo';
  /** Internal render resolution relative to the canvas (device pixels). */
  resolutionScale: number;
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
}

const low: Preset = {
  name: 'low',
  resolutionScale: 1,
  maxPixelRatio: 1,
  minResolutionScale: 1,
  dynamicResolution: false,
  taa: true,
  bloom: true,
  bloomStrength: 0.6,
  bloomRadius: 0.4,
  bloomThreshold: 0.6,
  maxLights: 12,
  shadowMapSize: 0,
  volumetricFog: false,
  backdropDensity: 0.5,
  exposure: 1.0,
};

const medium: Preset = {
  ...low,
  name: 'medium',
  resolutionScale: 0.75,
  maxPixelRatio: 2,
  minResolutionScale: 0.5,
  dynamicResolution: true,
  maxLights: 64,
  shadowMapSize: 1024,
  volumetricFog: true,
  backdropDensity: 1,
};

const high: Preset = {
  ...medium,
  name: 'high',
  resolutionScale: 1,
  minResolutionScale: 0.6,
  maxLights: 256,
  shadowMapSize: 2048,
  backdropDensity: 1.5,
};

/** Photo is entered at runtime (Phase 7); defined now so code paths can branch on it. */
export const PHOTO: Preset = {
  ...high,
  name: 'photo',
  resolutionScale: 1,
  minResolutionScale: 1,
  dynamicResolution: false,
  maxLights: 512,
  shadowMapSize: 4096,
};

export const PRESETS: Record<PresetName, Preset> = { low, medium, high };

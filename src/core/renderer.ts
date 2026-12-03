import * as THREE from 'three/webgpu';
import type { AppParams } from './params';
import type { Preset } from './presets';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';

export interface RendererInfo {
  renderer: THREE.WebGPURenderer;
  backend: 'webgpu' | 'webgl2';
}

export const TONE_MAPPINGS: Record<AppParams['tm'], THREE.ToneMapping | 'neutral'> = {
  neutral: 'neutral',
  'neutral-stock': THREE.NeutralToneMapping,
  agx: THREE.AgXToneMapping,
  aces: THREE.ACESFilmicToneMapping,
};

export async function createRenderer(params: AppParams, preset: Preset, container: HTMLElement): Promise<RendererInfo> {
  const renderer = new THREE.WebGPURenderer({
    antialias: false, // TAA handles AA; MSAA would multiply tile memory on Apple GPUs.
    forceWebGL: params.webgl,
    powerPreference: 'high-performance',
    // Stats overlay only for now; Phase 8 dynamic resolution will also enable it.
    trackTimestamp: params.debug,
    // Reversed-Z (precision for decals/posters at distance). r187's ReflectorNode assumes standard depth in its
    // oblique near-plane clip; src/world/ReflectorNodeRZ.js is a vendored copy fixed for reversed depth.
    // WebGL2 fallback: off (needs EXT_clip_control).
    reversedDepthBuffer: !params.webgl,
    alpha: false,
  });
  // Clustered lighting needs compute: WebGPU only (the WebGL2 fallback keeps the light pool).
  // Sized to the scene: ~200-230 generated lights since the per-kind light pass (long signs emit several points);
  // 512 leaves room for Phase 4's signage. Measured peaks of 42-50 lights per cluster at entry/market/courtyard
  // before that pass, so 128 per cluster still has headroom.
  if (preset.lighting === 'clustered' && !params.webgl) renderer.lighting = new ClusteredLighting(512, 32, 24, 128);
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
  applyPixelRatio(renderer, preset, params.scale);
  renderer.setSize(window.innerWidth, window.innerHeight);
  // Tone mapping and exposure are applied by the post pipeline (renderer output transform is off there).
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = preset.shadowMapSize > 0;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  container.appendChild(renderer.domElement);
  return { renderer, backend };
}

/** Internal resolution: device pixels capped by maxPixelRatio, then scaled to the preset's pixel target. */
export function internalScale(preset: Preset, override: number | null, cssW: number, cssH: number): number {
  const dpr = Math.min(window.devicePixelRatio || 1, preset.maxPixelRatio);
  if (override !== null) return dpr * override;
  let scale = preset.resolutionScale;
  if (preset.targetPixels > 0) {
    const devicePixels = cssW * cssH * dpr * dpr;
    scale = Math.min(scale, Math.sqrt(preset.targetPixels / Math.max(1, devicePixels)));
  }
  return dpr * scale;
}

export function applyPixelRatio(renderer: THREE.WebGPURenderer, preset: Preset, override: number | null): void {
  renderer.setPixelRatio(internalScale(preset, override, window.innerWidth, window.innerHeight));
}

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
    // Reversed-Z is OFF: r187's ReflectorNode builds an oblique near-plane projection that assumes standard
    // depth, so with reversed depth the flood-water reflection renders empty. Revisit when SSR/reflection is
    // reworked (Phase 2/4) - either patch the oblique clip for reversed Z or move the mirror to a custom pass.
    reversedDepthBuffer: false,
    alpha: false,
  });
  // Clustered lighting needs compute: WebGPU only (the WebGL2 fallback keeps the light pool).
  if (preset.lighting === 'clustered' && !params.webgl) renderer.lighting = new ClusteredLighting();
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

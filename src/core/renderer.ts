import * as THREE from 'three/webgpu';
import type { AppParams } from './params';
import type { Preset } from './presets';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { MAX_CLUSTERED_LIGHTS } from '../lighting/clustered';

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
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
  applyPixelRatio(renderer, preset, params.scale);
  renderer.setSize(window.innerWidth, window.innerHeight);
  // Clustered lighting needs compute: WebGPU only (the WebGL2 fallback keeps the light pool).
  // Sized to the scene: ~160-230 generated lights since the per-kind light pass; CPU simulation of the cluster
  // assignment gave peaks of 55-77 lights per cluster at 720p (89 at reflector resolution), so 128 per cluster and
  // 512 lights have headroom (overflow is truncated silently: ClusteredCityLights warns above MAX_CLUSTERED_LIGHTS).
  // Tile size scales with the internal height so the grid stays ~40 x 23 tiles: per-cluster counts match the
  // 720p numbers and light-index memory stays ~11 MB instead of growing to ~44 MB at 1440p.
  if (preset.lighting === 'clustered' && !params.webgl) {
    const h = renderer.getDrawingBufferSize(new THREE.Vector2()).y;
    const tile = Math.max(16, Math.round((32 * h) / 720 / 8) * 8);
    renderer.lighting = new ClusteredLighting(MAX_CLUSTERED_LIGHTS, tile, 24, 128);
  }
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

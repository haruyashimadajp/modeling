import * as THREE from 'three/webgpu';
import type { AppParams } from './params';
import type { Preset } from './presets';

export interface RendererInfo {
  renderer: THREE.WebGPURenderer;
  backend: 'webgpu' | 'webgl2';
}

export async function createRenderer(params: AppParams, preset: Preset, container: HTMLElement): Promise<RendererInfo> {
  const renderer = new THREE.WebGPURenderer({
    antialias: false, // TAA handles AA; MSAA would multiply tile memory on Apple GPUs.
    forceWebGL: params.webgl,
    powerPreference: 'high-performance',
    trackTimestamp: params.debug,
    // In shot mode we read the canvas back via the compositor; keep the drawing buffer.
    alpha: false,
  });
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
  applyPixelRatio(renderer, preset, params.scale);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = preset.exposure;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = preset.shadowMapSize > 0;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  container.appendChild(renderer.domElement);
  return { renderer, backend };
}

export function applyPixelRatio(renderer: THREE.WebGPURenderer, preset: Preset, override: number | null): void {
  const dpr = Math.min(window.devicePixelRatio || 1, preset.maxPixelRatio);
  renderer.setPixelRatio(dpr * (override ?? preset.resolutionScale));
}

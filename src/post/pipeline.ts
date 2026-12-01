// Post chain (PLAN.md §5.8).
//
//   scene pass (MRT colour + velocity) -> [HDR stages: TRAA] -> bloom (soft knee, weighted mips)
//   -> renderOutput (tone mapping + sRGB) -> [display stages: lift/grade, dither]
//
// outputColorTransform is disabled so display-referred stages (LUT grade, grain, vignette, CA, dither)
// can run after tone mapping. rebuild() swaps the graph at runtime (photo mode will replace TRAA with an
// accumulation node). Exposure is a single control: renderer.toneMappingExposure.

import * as THREE from 'three/webgpu';
import { mrt, output, pass, velocity, renderOutput, screenCoordinate, frameId, hash, vec3, vec4, float, uniform } from 'three/tsl';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { Preset } from '../core/presets';

export interface PostOptions {
  taa: boolean;
  bloom: boolean;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  toneMapping: THREE.ToneMapping;
  dither: boolean;
}

export interface PostPipeline {
  pipeline: THREE.RenderPipeline;
  options: PostOptions;
  render(): void;
  rebuild(opts: Partial<PostOptions>): void;
  dispose(): void;
}

export function postOptionsFromPreset(preset: Preset, toneMapping: THREE.ToneMapping): PostOptions {
  return {
    taa: preset.taa,
    bloom: preset.bloom,
    bloomStrength: preset.bloomStrength,
    bloomRadius: preset.bloomRadius,
    bloomThreshold: preset.bloomThreshold,
    toneMapping,
    dither: true,
  };
}

/** Blue-black shadow lift (display referred). Phase 4 replaces this with the LUT grade. */
const LIFT = uniform(new THREE.Vector3(0.004, 0.006, 0.014));

export function createPostPipeline(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  initial: PostOptions,
): PostPipeline {
  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false;
  const state: PostPipeline = {
    pipeline,
    options: { ...initial },
    render: () => pipeline.render(),
    rebuild: (opts) => {
      Object.assign(state.options, opts);
      build();
    },
    dispose: () => pipeline.dispose(),
  };

  function build(): void {
    const o = state.options;
    const scenePass = pass(scene, camera);
    if (o.taa) scenePass.setMRT(mrt({ output, velocity }));
    const color = scenePass.getTextureNode('output');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let hdr: any = color;
    if (o.taa) hdr = traa(color, scenePass.getTextureNode('depth'), scenePass.getTextureNode('velocity'), camera);
    if (o.bloom) {
      const b = bloom(hdr, 1, o.bloomRadius, o.bloomThreshold);
      // Soft knee so flickering tubes fade in and out of the bloom instead of popping.
      b.smoothWidth.value = Math.max(0.5, o.bloomThreshold);
      // Tight core, faint long tail (mip 0 is the sharpest).
      const w = [1.0, 0.55, 0.35, 0.28, 0.22];
      b.bloomTintColors.forEach((v: THREE.Vector3, i: number) => v.setScalar(w[i]));
      hdr = hdr.add(b.mul(o.bloomStrength));
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let ldr: any = renderOutput(hdr, o.toneMapping, THREE.SRGBColorSpace);
    ldr = vec4(ldr.rgb.add(LIFT.mul(float(1).sub(ldr.rgb))), ldr.a);
    if (o.dither) {
      // Triangular-PDF dither, +-1 LSB, decorrelated per frame.
      const seed = screenCoordinate.x.add(screenCoordinate.y.mul(4099.0)).add(float(frameId).mul(7919.0).mod(65536.0));
      const n = hash(seed).add(hash(seed.add(1234567.0))).sub(1.0);
      ldr = vec4(ldr.rgb.add(vec3(n.div(255.0))), ldr.a);
    }
    pipeline.outputNode = ldr;
    pipeline.needsUpdate = true;
  }

  build();
  return state;
}

// Post chain (PLAN.md §5.8). Phase 0: scene pass (MRT colour + velocity) -> TRAA -> bloom -> AgX tone mapping.
// Later phases slot GTAO, SSR, fog composite, LUT grading, grain etc. in between.

import * as THREE from 'three/webgpu';
import { mrt, output, pass, velocity, uniform } from 'three/tsl';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { Preset } from '../core/presets';

export interface PostPipeline {
  pipeline: THREE.RenderPipeline;
  render(): void;
  setExposure(v: number): void;
  dispose(): void;
}

export function createPostPipeline(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  preset: Preset,
): PostPipeline {
  const pipeline = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera);
  if (preset.taa) {
    scenePass.setMRT(mrt({ output, velocity }));
  }
  const color = scenePass.getTextureNode('output');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let node: any = color;
  if (preset.taa) {
    const depth = scenePass.getTextureNode('depth');
    const vel = scenePass.getTextureNode('velocity');
    node = traa(color, depth, vel, camera);
  }
  if (preset.bloom) {
    const b = bloom(node, preset.bloomStrength, preset.bloomRadius, preset.bloomThreshold);
    node = node.add(b);
  }
  const exposure = uniform(1);
  pipeline.outputNode = node.mul(exposure);
  return {
    pipeline,
    render: () => pipeline.render(),
    setExposure: (v: number) => {
      exposure.value = v;
    },
    dispose: () => pipeline.dispose(),
  };
}

// Post chain (PLAN.md §5.8).
//
//   scene pass (MRT colour + velocity) -> [HDR stages: TRAA] -> bloom (soft knee, weighted mips)
//   -> renderOutput (tone mapping + sRGB) -> [display stages: lift/grade, dither]
//
// outputColorTransform is disabled so display-referred stages (LUT grade, grain, vignette, CA, dither)
// can run after tone mapping. rebuild() swaps the graph at runtime (photo mode will replace TRAA with an
// accumulation node). Exposure is a single control: renderer.toneMappingExposure.

import * as THREE from 'three/webgpu';
import {
  mrt, output, pass, velocity, renderOutput, screenCoordinate, frameId, hash, vec3, vec4, float, uniform,
  Fn, min, max, mix, select, smoothstep, luminance, uint, normalView, packNormalToRGB, unpackRGBToNormal, sample,
  screenUV,
} from 'three/tsl';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { ao as gtao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { Preset } from '../core/presets';

export interface PostOptions {
  taa: boolean;
  bloom: boolean;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  /** 'neutral' = soft-toe Neutral (custom, default); otherwise a stock three operator. */
  toneMapping: THREE.ToneMapping | 'neutral';
  dither: boolean;
  exposure: number;
  /** Screen-space reflections for wet ground (0 = off, else resolution scale of the SSR pass). */
  ssr: number;
  /** GTAO, AO layer (c) of PLAN §5.4 (0 = off, else GTAO resolution scale; reads the scene pass's depth/normal MRT). */
  gtao: number;
}

export interface PostPipeline {
  pipeline: THREE.RenderPipeline;
  options: PostOptions;
  render(): void;
  rebuild(opts: Partial<PostOptions>): void;
  setExposure(v: number): void;
  /** Call after renderer.setSize / setPixelRatio. */
  resize(): void;
  /** Compile the scene pass's pipelines (with its MRT targets) ahead of the first frame. */
  compile(): Promise<void>;
  dispose(): void;
}

/** Bloom runs at a fixed internal height so its radius is a constant fraction of the frame at any resolution. */
const BLOOM_LINES = 360;

/**
 * Khronos PBR Neutral with a softened toe and less highlight desaturation. The stock operator subtracts up to
 * 0.04 from every channel (crushing night shadows and pushing dark tints to pure hue) and desaturates
 * aggressively above ~2x, which turns neon pastel. TOE scales the offset, DESAT the shoulder desaturation.
 */
const softNeutral = Fn(([c]: [any]) => {
  const TOE = 0.25;
  const DESAT = 0.05;
  const start = 0.8 - 0.04;
  const x = min(c.r, min(c.g, c.b));
  const offset = select(x.lessThan(0.08), x.sub(x.mul(x).mul(6.25)), float(0.04)).mul(TOE);
  const col = c.sub(offset);
  const peak = max(col.r, max(col.g, col.b));
  const d = 1 - start;
  const newPeak = float(1).sub(float(d * d).div(peak.add(d - start)));
  const comp = col.mul(newPeak.div(peak));
  const g = float(1).sub(float(1).div(peak.sub(newPeak).mul(DESAT).add(1)));
  const shoulder = mix(comp, vec3(newPeak), g);
  return select(peak.lessThan(start), col, shoulder);
});

/** Bright pass on a mix of luminance and max channel so saturated magenta/blue neon blooms like cyan. */
const neonHighPass = Fn(({ input, threshold, smoothWidth }: { input: any; threshold: any; smoothWidth: any }) => {
  const v = mix(luminance(input.rgb), max(input.r, max(input.g, input.b)), 0.6);
  return mix(vec4(0), input, smoothstep(threshold, threshold.add(smoothWidth), v));
});

export function postOptionsFromPreset(preset: Preset, toneMapping: THREE.ToneMapping | 'neutral'): PostOptions {
  return {
    taa: preset.taa,
    bloom: preset.bloom,
    bloomStrength: preset.bloomStrength,
    bloomRadius: preset.bloomRadius,
    bloomThreshold: preset.bloomThreshold,
    toneMapping,
    dither: true,
    exposure: preset.exposure,
    ssr: preset.ssr ? preset.ssrScale : 0,
    gtao: preset.gtao ? preset.gtaoScale : 0,
  };
}

/** Blue-black shadow lift (display referred). Phase 4 replaces this with the LUT grade. */
const LIFT = uniform(new THREE.Vector3(0.003, 0.005, 0.012));

export function createPostPipeline(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  initial: PostOptions,
): PostPipeline {
  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false;
  // Exposure is applied in scene-linear before bloom, so the bloom threshold is exposure-independent and
  // there is exactly one exposure control. renderer.toneMappingExposure stays 1.
  renderer.toneMappingExposure = 1;
  const exposure = uniform(initial.exposure);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let bloomNode: any = null;
  // Nodes owning render targets from the current build; disposed before every rebuild.
  let owned: { dispose(): void }[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let currentPass: any = null;
  const disposeOwned = () => {
    for (const n of owned) n.dispose();
    owned = [];
  };
  const size = new THREE.Vector2();
  const updateBloomScale = () => {
    if (!bloomNode) return;
    renderer.getDrawingBufferSize(size);
    bloomNode.setResolutionScale(Math.min(1, BLOOM_LINES / Math.max(1, size.y)));
  };
  const state: PostPipeline = {
    pipeline,
    options: { ...initial },
    render: () => pipeline.render(),
    rebuild: (opts) => {
      Object.assign(state.options, opts);
      build();
    },
    setExposure: (v) => {
      state.options.exposure = v;
      exposure.value = v;
    },
    resize: updateBloomScale,
    compile: async () => {
      if (!currentPass) return;
      // PassNode.setup() normally sets these on the first render; the warm-up compile runs before that, and a
      // Depth24Plus target would break TRAA's Depth32Float history copy under reversed-Z.
      currentPass.renderTarget.texture.type = renderer.getOutputBufferType();
      if (renderer.reversedDepthBuffer && currentPass.renderTarget.depthTexture) currentPass.renderTarget.depthTexture.type = THREE.FloatType;
      await currentPass.compileAsync(renderer);
    },
    dispose: () => {
      disposeOwned();
      pipeline.dispose();
    },
  };

  function build(): void {
    const o = state.options;
    disposeOwned();
    const scenePass = pass(scene, camera);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let gtaoTex: any = null;
    currentPass = scenePass;
    owned.push(scenePass);
    // MRT: colour, velocity (TRAA), and for SSR a view normal + (reflectivity, roughness) pair. Materials that
    // want SSR (the uber material) override `refl` through their own mrtNode; everything else reflects nothing.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const outputs: Record<string, any> = { output };
    if (o.taa) outputs.velocity = velocity;
    // refl = (SSR reflectivity, roughness, GTAO weight on the lit result). Materials without an override (the
    // unlit flood mirror, sky, backdrop) reflect nothing and take no AO; the uber material opts in.
    const needN = o.ssr > 0 || o.gtao > 0;
    if (needN) {
      outputs.normal = packNormalToRGB(normalView);
      outputs.refl = vec3(0, 1, 0);
    }
    if (o.taa || needN) scenePass.setMRT(mrt(outputs));
    if (needN) {
      scenePass.getTexture('normal').type = THREE.UnsignedByteType;
      scenePass.getTexture('refl').type = THREE.UnsignedByteType;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let color: any = scenePass.getTextureNode('output');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let ssrRGB: any = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nrm: any = needN ? sample((uvN: any) => unpackRGBToNormal(scenePass.getTextureNode('normal').sample(uvN).rgb)) : null;
    if (o.gtao > 0) {
      // AO layer (c): GTAO (r187 GTAONode) from the scene pass's own depth + view-normal MRT, at o.gtao resolution
      // (GTAONode sizes its target from the drawing buffer x resolutionScale). Applied in post to the lit result,
      // weighted by refl.b (0 on emitters and non-uber materials): at night nearly all light is direct from local
      // emitters, so indirect-only AO was invisible, and this avoids a second geometry pass. TRAA accumulates the
      // noise and softens the half-resolution edges.
      const a = gtao(scenePass.getTextureNode('depth'), nrm, camera);
      a.resolutionScale = o.gtao;
      a.radius.value = 1.0;
      a.thickness.value = 1.0;
      a.samples.value = 12;
      owned.push(a);
      gtaoTex = a.getTextureNode();
    }
    if (o.ssr > 0) {
      const refl = scenePass.getTextureNode('refl');
      const s = ssr(color, scenePass.getTextureNode('depth'), nrm, {
        metalnessNode: refl.r,
        roughnessNode: refl.g,
        camera,
      });
      s.resolutionScale = o.ssr;
      s.maxDistance.value = 30;
      s.thickness.value = 0.35;
      s.quality.value = 0.5;
      owned.push(s);
      ssrRGB = s.rgb;
    }
    if (gtaoTex) {
      const w = scenePass.getTextureNode('refl').b.mul(0.65);
      color = vec4(color.rgb.mul(mix(float(1), gtaoTex.sample(screenUV).r, w)), color.a);
    }
    if (ssrRGB) color = color.add(ssrRGB);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let hdr: any = color;
    if (o.taa) {
      hdr = traa(color, scenePass.getTextureNode('depth'), scenePass.getTextureNode('velocity'), camera);
      owned.push(hdr);
    }
    exposure.value = o.exposure;
    hdr = vec4(hdr.rgb.mul(exposure), hdr.a);
    bloomNode = null;
    if (o.bloom) {
      const b = bloom(hdr, o.bloomStrength, o.bloomRadius, o.bloomThreshold);
      owned.push(b);
      b.highPassFn = neonHighPass;
      bloomNode = b;
      updateBloomScale();
      // Soft knee so flickering tubes fade in and out of the bloom instead of popping.
      b.smoothWidth.value = Math.max(0.5, o.bloomThreshold);
      // Tight core, faint long tail (mip 0 is the sharpest).
      const w = [1.0, 0.55, 0.35, 0.28, 0.22];
      b.bloomTintColors.forEach((v: THREE.Vector3, i: number) => v.setScalar(w[i]));
      hdr = hdr.add(b);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let ldr: any =
      o.toneMapping === 'neutral'
        ? renderOutput(vec4(softNeutral(hdr.rgb), hdr.a), THREE.NoToneMapping, THREE.SRGBColorSpace)
        : renderOutput(hdr, o.toneMapping, THREE.SRGBColorSpace);
    ldr = vec4(ldr.rgb.add(LIFT.mul(float(1).sub(ldr.rgb))), ldr.a);
    if (o.dither) {
      // Triangular-PDF dither, +-1 LSB, decorrelated per frame.
      // Integer seed math (a float frame counter loses precision after a few thousand frames).
      const seed = uint(screenCoordinate.x).add(uint(screenCoordinate.y).mul(uint(4099))).add(frameId.mul(uint(7919)));
      const n = hash(seed).add(hash(seed.add(uint(1234567)))).sub(1.0);
      ldr = vec4(ldr.rgb.add(vec3(n.div(255.0))), ldr.a);
    }
    if (gtaoTex && new URLSearchParams(location.search).get('debugao') === '1') ldr = vec4(vec3(gtaoTex.sample(screenUV).r), 1);
    pipeline.outputNode = ldr;
    pipeline.needsUpdate = true;
  }

  build();
  return state;
}

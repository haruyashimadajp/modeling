// Scene assembly from CityData: chunk meshes, water, backdrop.

import * as THREE from 'three/webgpu';
import type { Node, UniformNode } from 'three/webgpu';
import type { CityData } from '../gen/types';
import { createBlockoutMaterial } from '../materials/blockout';
import { createUberMaterial } from '../materials/uber';
import { LAYER, type MaterialTextures } from '../materials/textures';
import { createBackdrop } from './backdrop';
import { positionWorld, cameraPosition, normalize, dot, float, pow, mix, vec2, vec3, screenUV, length, texture, int } from 'three/tsl';
import { rainRipple, footprint } from '../materials/rain';
import { reflector } from './ReflectorNodeRZ.js';

/**
 * Detail chunks beyond this distance (m, from the camera to the chunk bounds) are hidden: their contents (junction
 * boxes, vents, clutter, 1-3 cm cables) are a few pixels or less there. Chunks are 12 m wide, so in practice detail
 * fades out between 30 and 42 m.
 */
export const DETAIL_RANGE = 30;
/**
 * Detail chunks live on this layer only. The main camera enables it (update()); the planar reflection's virtual camera
 * keeps the default mask (layer 0), so detail is not drawn a second time into the flood reflection. Measured at entry,
 * seed 1, Low: the reflection pass was ~45 % of the frame's triangles.
 */
export const DETAIL_LAYER = 1;

export interface CityScene {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  /** Per frame: hide detail chunks whose bounds are farther than DETAIL_RANGE from the camera (LOD, PLAN §6). */
  update(camera: THREE.Camera): void;
  /** A/B (debug keys): POM on/off by swapping to a POM-free build of the material (no taps, not just no offset). */
  setPom(on: boolean): void;
  /** A/B (debug keys): planar reflection on/off (the reflector only renders while its material is drawn). */
  setPlanar(on: boolean): void;
  dispose(): void;
}

export function buildCityScene(
  city: CityData,
  reflectionScale: number,
  tex: MaterialTextures | null,
  time: UniformNode<"float", number>,
  pomSteps = 0,
  debugWeather = false,
): CityScene {
  const group = new THREE.Group();
  group.name = 'city';
  // Uber material when the baked texture arrays exist (WebGPU); flat blockout palette on the WebGL2 fallback.
  const material = tex ? createUberMaterial({ tex, time, pomSteps, debugWeather }) : createBlockoutMaterial();
  let noPom: THREE.Material | null = null;
  const meshes: THREE.Mesh[] = [];
  const details: THREE.Mesh[] = [];
  const box = new THREE.Box3();
  const waters: { mesh: THREE.Mesh; on: THREE.Material; off: THREE.Material }[] = [];
  for (const c of city.chunks) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(c.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(c.normal, 3));
    g.setAttribute('surf', new THREE.BufferAttribute(c.surf, 4, true));
    g.setAttribute('fac', new THREE.BufferAttribute(c.fac, 4));
    g.setAttribute('win', new THREE.BufferAttribute(c.win, 4, true));
    g.setAttribute('wab', new THREE.BufferAttribute(c.wab, 4, true));
    g.setIndex(new THREE.BufferAttribute(c.index, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = `chunk ${c.key}`;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    // Detail chunks (small modules, clutter, cables) cast no shadow and are hidden beyond DETAIL_RANGE (update()).
    mesh.castShadow = c.key !== 'far' && !c.detail;
    group.add(mesh);
    meshes.push(mesh);
    if (c.detail) {
      mesh.layers.set(DETAIL_LAYER);
      details.push(mesh);
    }
  }
  // Water surfaces (flooded courtyard): planar reflection wobbled by rain ripples (rain.ts).
  for (let i = 0; i < city.water.length; i += 5) {
    const [x0, z0, x1, z1, y] = city.water.subarray(i, i + 5);
    const plainWater = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(0.006, 0.008, 0.01), roughness: 0.08, metalness: 0 });
    let waterMat: THREE.Material = plainWater;
    if (reflectionScale > 0) {
      // Planar reflection (flat flood water is the one case where it beats SSR: signs off screen still reflect).
      const refl = reflector({ resolutionScale: reflectionScale });
      refl.target.rotateX(-Math.PI / 2);
      refl.target.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
      group.add(refl.target);
      const v = normalize(cameraPosition.sub(positionWorld));
      const fres = pow(float(1).sub(dot(v, vec3(0, 1, 0)).clamp(0, 1)), 4);
      // Rain on the flood: the same drop ripples as the puddles (rain.ts) wobble the mirror lookup and catch a faint
      // sheen on the ring crests, so the pool reads as water being rained on rather than black glass.
      // Rings fade per layer once they drop below ~8 px (footprint). Beyond that the rain shows as a filtered
      // disturbance: two drifting samples of the macro layer's noise (mipmapped, so it cannot alias) wobble the lookup.
      const rg = rainRipple(positionWorld.xz, time, footprint(positionWorld.xz));
      let wob: Node<"vec2"> = vec2(0, 0);
      if (tex) {
        const t = time.mul(0.05);
        const n1 = texture(tex.albedo, positionWorld.xz.div(1.7).add(vec2(t, t.mul(0.6)))).depth(int(LAYER.MACRO)).ga;
        const n2 = texture(tex.albedo, positionWorld.xz.div(1.1).sub(vec2(t.mul(0.7), t))).depth(int(LAYER.MACRO)).ga;
        wob = n1.add(n2).sub(1);
      }
      refl.uvNode = screenUV.flipX().add(rg.mul(0.006)).add(wob.mul(0.0025));
      const crest = length(rg).mul(fres.mul(0.7).add(0.3));
      // Dirty flood water: dark, slightly murky reflection.
      // Unlit: the mirror already carries every light's highlight; an analytic GGX lobe on top doubled them
      // (star-shaped hotspots) and showed lights the reflection correctly hides behind walls.
      const m = new THREE.MeshBasicNodeMaterial();
      m.colorNode = vec3(0.004, 0.005, 0.006).add(refl.rgb.mul(mix(float(0.18), float(0.6), fres)).mul(vec3(0.9, 0.95, 1.0)))
        .add(vec3(0.012, 0.01, 0.016).mul(crest));
      waterMat = m;
    }
    const w = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), waterMat);
    w.rotation.x = -Math.PI / 2;
    w.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    w.name = 'water';
    // Occlusion query: the reflector skips its pass while the pool is hidden (ReflectorNodeRZ updateBefore).
    w.occlusionTest = true;
    group.add(w);
    waters.push({ mesh: w, on: waterMat, off: plainWater });
  }
  const backdrop = createBackdrop(city.backdrop);
  group.add(backdrop);
  return {
    group,
    meshes,
    update(camera: THREE.Camera) {
      camera.layers.enable(DETAIL_LAYER);
      const p = camera.position;
      for (const m of details) {
        box.copy(m.geometry.boundingBox!);
        m.visible = box.distanceToPoint(p) < DETAIL_RANGE;
      }
    },
    setPom(on: boolean) {
      if (!tex || pomSteps <= 0) return;
      if (!on && !noPom) noPom = createUberMaterial({ tex, time, pomSteps: 0, debugWeather });
      for (const m of meshes) m.material = on ? material : noPom!;
    },
    setPlanar(on: boolean) {
      for (const w of waters) w.mesh.material = on ? w.on : w.off;
    },
    dispose() {
      noPom?.dispose();
      for (const m of meshes) m.geometry.dispose();
      material.dispose();
    },
  };
}

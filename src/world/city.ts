// Scene assembly from CityData: chunk meshes, water, backdrop.

import * as THREE from 'three/webgpu';
import type { CityData } from '../gen/types';
import { createBlockoutMaterial } from '../materials/blockout';
import { createUberMaterial } from '../materials/uber';
import type { MaterialTextures } from '../materials/textures';
import { createBackdrop } from './backdrop';
import { positionWorld, cameraPosition, normalize, dot, float, pow, mix, vec3 } from 'three/tsl';
import { reflector } from './ReflectorNodeRZ.js';

export interface CityScene {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  dispose(): void;
}

export function buildCityScene(
  city: CityData,
  reflectionScale: number,
  tex: MaterialTextures | null,
  time: { value: number },
  pomSteps = 0,
): CityScene {
  const group = new THREE.Group();
  group.name = 'city';
  // Uber material when the baked texture arrays exist (WebGPU); flat blockout palette on the WebGL2 fallback.
  const material = tex ? createUberMaterial({ tex, time, pomSteps }) : createBlockoutMaterial();
  const meshes: THREE.Mesh[] = [];
  for (const c of city.chunks) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(c.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(c.normal, 3));
    g.setAttribute('surf', new THREE.BufferAttribute(c.surf, 4, true));
    g.setAttribute('fac', new THREE.BufferAttribute(c.fac, 2));
    g.setIndex(new THREE.BufferAttribute(c.index, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = `chunk ${c.key}`;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.castShadow = c.key !== 'far';
    group.add(mesh);
    meshes.push(mesh);
  }
  // Water surfaces (flooded courtyard). Phase 2/4 add ripples and SSR; for now a dark glossy sheet.
  for (let i = 0; i < city.water.length; i += 5) {
    const [x0, z0, x1, z1, y] = city.water.subarray(i, i + 5);
    let waterMat: THREE.Material = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(0.006, 0.008, 0.01), roughness: 0.08, metalness: 0 });
    if (reflectionScale > 0) {
      // Planar reflection (flat flood water is the one case where it beats SSR: signs off screen still reflect).
      const refl = reflector({ resolutionScale: reflectionScale });
      refl.target.rotateX(-Math.PI / 2);
      refl.target.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
      group.add(refl.target);
      const v = normalize(cameraPosition.sub(positionWorld));
      const fres = pow(float(1).sub(dot(v, vec3(0, 1, 0)).clamp(0, 1)), 4);
      // Dirty flood water: dark, slightly murky reflection; ripples come with the rain (Phase 5).
      // Unlit: the mirror already carries every light's highlight; an analytic GGX lobe on top doubled them
      // (star-shaped hotspots) and showed lights the reflection correctly hides behind walls.
      const m = new THREE.MeshBasicNodeMaterial();
      m.colorNode = vec3(0.004, 0.005, 0.006).add(refl.rgb.mul(mix(float(0.35), float(0.85), fres)).mul(vec3(0.9, 0.95, 1.0)));
      waterMat = m;
    }
    const w = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), waterMat);
    w.rotation.x = -Math.PI / 2;
    w.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    w.name = 'water';
    group.add(w);
  }
  const backdrop = createBackdrop(city.backdrop);
  group.add(backdrop);
  return {
    group,
    meshes,
    dispose() {
      for (const m of meshes) m.geometry.dispose();
      material.dispose();
    },
  };
}
